import crypto from 'crypto';
import db from '../../models/index';
import { PERMISSIONS, PUBLIC_PATHS, PUBLIC_PREFIXES, BOT_ALLOWED_PREFIXES, ROLES } from '../config/permissions';
import JWTAction from './JWTAction';

const isPublicPath = (path) =>
    PUBLIC_PATHS.includes(path) ||
    (PUBLIC_PREFIXES || []).some((prefix) => path.startsWith(prefix));

const normalizeIp = (rawIp) => String(rawIp || '').replace(/^::ffff:/, '').trim();

const isAllowedBotIp = (req) => {
    const rawList = String(process.env.BOT_ALLOWED_IPS || '').trim();
    if (!rawList) return true; // Để trống = không bật IP whitelist (dev local / ngrok)
    const allowedSet = new Set(
        rawList.split(',').map((ip) => normalizeIp(ip)).filter(Boolean)
    );
    if (allowedSet.size === 0) return true;

    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0];
    const clientIp = normalizeIp(forwarded || req.ip || req.socket?.remoteAddress);
    return allowedSet.has(clientIp);
};

const isValidBotApiKey = (incomingKey) => {
    const expectedKey = process.env.BOT_API_KEY;
    if (!incomingKey || !expectedKey) return false;
    const incomingBuf = Buffer.from(String(incomingKey));
    const expectedBuf = Buffer.from(String(expectedKey));
    if (incomingBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(incomingBuf, expectedBuf);
};

const checkUserJWT = async (req, res, next) => {
    try {
        if (isPublicPath(req.path)) {
            // Route công khai (VD: /api/owllee/*): nếu có Bearer JWT hợp lệ thì vẫn giải mã req.user để định danh user đang chat
            const optionalToken = req.headers.authorization?.split(' ')[1];
            if (optionalToken) {
                const decoded = JWTAction.verifyToken(optionalToken);
                if (decoded && decoded.scope !== 'bot_turn') {
                    req.user = decoded;
                }
            }
            return next();
        }

        // 1. Xác thực Server-to-Server cho Bot (Owllee) — hỗ trợ bookingcarekey (không dấu '-' cho UI Owllee), x_bookingcare_key và x-bookingcare-key
        const apiKey =
            req.headers['bookingcarekey'] ||
            req.headers['x-bookingcare-key'] ||
            req.headers['x_bookingcare_key'];
        if (apiKey) {
            if (!isValidBotApiKey(apiKey)) {
                return res.status(401).json({
                    errCode: -1,
                    message: 'API Key không hợp lệ!'
                });
            }

            // Lớp bảo vệ 3: IP Whitelist (chỉ bật khi cấu hình BOT_ALLOWED_IPS trong .env)
            if (!isAllowedBotIp(req)) {
                console.warn(`[BOT AUTH BLOCKED IP] Rejected ${req.method} ${req.path} from IP=${req.headers['x-forwarded-for'] || req.ip}`);
                return res.status(403).json({
                    errCode: 403,
                    message: 'IP gọi API Bot không nằm trong danh sách cho phép!'
                });
            }

            req.isBot = true;
            // Nếu Workflow gửi kèm Authorization: Bearer <short_lived_bot_turn_token> từ bước exchange-turn-code
            const authHeader = req.headers.authorization;
            if (authHeader) {
                const match = /^Bearer\s+(.+)$/i.exec(String(authHeader).trim());
                const botToken = match ? match[1].trim() : '';
                const botDecoded = botToken ? JWTAction.verifyBotTurnToken(botToken) : null;
                if (!botDecoded) {
                    return res.status(401).json({
                        errCode: 401,
                        message: 'Bot turn token không hợp lệ hoặc đã hết hạn!'
                    });
                }

                // Lớp bảo vệ 2 (OAuth2 Replay Revocation): kiểm tra jti có bị thu hồi do phát hiện dùng lại turn_code không
                if (botDecoded.jti) {
                    try {
                        const tokenRecord = await db.BotTurnCode.findOne({
                            where: { issuedJti: botDecoded.jti },
                            attributes: ['revokedAt'],
                            raw: true
                        });
                        if (!tokenRecord || tokenRecord.revokedAt) {
                            return res.status(401).json({
                                errCode: 401,
                                message: 'Bot turn token đã bị thu hồi do phát hiện bất thường!'
                            });
                        }
                    } catch (dbErr) {
                        console.log('[BOT AUTH REVOCATION CHECK ERROR]', dbErr?.message);
                        return res.status(500).json({
                            errCode: -1,
                            message: 'Lỗi kiểm tra trạng thái xác thực Bot!'
                        });
                    }
                }
                req.botTurnUser = botDecoded;
            }
            console.log(`[BOT AUTH] Owllee called ${req.method} ${req.path}${req.botTurnUser ? ` (turnUser=${req.botTurnUser.id})` : ''}`);
            return next();
        }

        // 2. Xác thực người dùng web qua Bearer JWT Token
        let tokenFromHeader = req.headers.authorization?.split(' ')[1];
        if (tokenFromHeader) {
            let decoded = JWTAction.verifyToken(tokenFromHeader);
            if (decoded && decoded.scope !== 'bot_turn') {
                req.user = decoded; // Lưu thông tin vào req để dùng cho bước sau
                // decoded {user: {id: '', roleId: ''}}
                next();
            } else {
                return res.status(401).json({
                    errCode: -1,
                    message: 'Token không hợp lệ hoặc đã hết hạn!'
                });
            }
        } else {
            return res.status(401).json({
                errCode: -1,
                message: 'Bạn chưa đăng nhập (Thiếu Token)!'
            });
        }
    } catch (error) {
        console.log('[AUTH MIDDLEWARE ERROR]', error?.message || error);
        if (!res.headersSent) {
            return res.status(500).json({
                errCode: -1,
                message: 'Lỗi hệ thống khi xác thực!'
            });
        }
    }
};

const checkUserPermission = (req, res, next) => {
    const path = req.path;
    const user = req.user; // Đã lấy được từ verifyToken

    // 1. Nếu là đường dẫn công khai -> Cho qua luôn
    if (isPublicPath(path)) return next();

    // 2. Nếu là Bot (Owllee) đã xác thực bằng x-bookingcare-key -> Chỉ cho phép /api/bot/*
    if (req.isBot) {
        const isAllowed = BOT_ALLOWED_PREFIXES.some((prefix) => path.startsWith(prefix));
        if (isAllowed) {
            return next();
        }
        return res.status(403).json({
            errCode: -1,
            message: 'API Key của Bot không có quyền truy cập endpoint này!'
        });
    }

    if (user) {
        // 3. Nếu là ADMIN -> Cho qua tất cả
        if (user.roleId === ROLES.ADMIN) return next();

        // 4. Kiểm tra xem Role hiện tại có nằm trong danh sách cho phép của Path này không
        const allowedPaths = PERMISSIONS[user.roleId] || [];
        if (allowedPaths.includes(path)) {
            return next();
        }
    }

    // 5. Mặc định là chặn nếu không thỏa mãn các điều kiện trên
    return res.status(403).json({
        errCode: -1,
        message: 'Bạn không có quyền truy cập luồng này!'
    });
};

export {
    checkUserPermission,
    checkUserJWT
};
