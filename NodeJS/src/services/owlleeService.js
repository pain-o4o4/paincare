import axios from 'axios';
import crypto from 'crypto';
import db from '../../models/index';
import JWTAction from '../middleware/JWTAction';
require('dotenv').config();

const shouldSendTurnCodeContext = () =>
    String(process.env.OWLLEE_SEND_TURN_CODE_CONTEXT || 'false').toLowerCase() === 'true';

// Tạo mã đổi vé 1 lần dùng (mã hóa AES-256-GCM gồm userId + nonce + exp 90s, đồng thời lưu nonce vào DB để khóa 1 lần dùng)
let issueBotTurnCodeService = ({ userId, conversationId = null }) => {
    return new Promise(async (resolve, reject) => {
        try {
            const cleanUserId = parseInt(userId, 10);
            if (Number.isNaN(cleanUserId)) {
                return resolve({ errCode: 1, errMessage: 'Thiếu userId hợp lệ' });
            }
            const nonce = crypto.randomBytes(16).toString('hex');
            const expiresAtMs = Date.now() + 90 * 1000;
            const expiresAt = new Date(expiresAtMs);
            const cleanConvId = conversationId ? String(conversationId).trim() : null;

            await db.BotTurnCode.create({
                code: nonce,
                userId: cleanUserId,
                conversationId: cleanConvId,
                expiresAt,
                usedAt: null,
                issuedJti: null,
                revokedAt: null
            });

            const encryptedCode = JWTAction.encryptBotTurnCode({
                userId: cleanUserId,
                nonce,
                conversationId: cleanConvId,
                expiresAtMs
            });
            resolve({ errCode: 0, code: encryptedCode, nonce, expiresAt });
        } catch (error) {
            reject(error);
        }
    });
};

const getConfig = () => ({
    baseUrl: (process.env.OWLLEE_BASE_URL || 'https://owlla-dev.ih1.thinklabs.com.vn/api/public/v1').replace(/\/$/, ''),
    apiKey: process.env.OWLLEE_API_KEY || '',
    agentId: process.env.OWLLEE_AGENT_ID || ''
});

const getAuthHeaders = (apiKey) => ({
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
});

const mapOwlleeError = (error) => {
    const status = error?.response?.status || 500;
    const code = error?.response?.data?.error?.code || 'internal_error';
    const rawMsg = error?.response?.data?.error?.message || error.message;

    if (code === 'agent_not_published') {
        return { status: 400, errCode: 400, errMessage: 'Trợ lý AI đang được cập nhật, vui lòng thử lại sau.' };
    }
    if (['invalid_key', 'key_revoked', 'key_inactive', 'forbidden'].includes(code)) {
        return { status: 503, errCode: 503, errMessage: 'Dịch vụ Trợ lý AI tạm thời chưa sẵn sàng (lỗi cấu hình).' };
    }
    if (code === 'rate_limited' || status === 429) {
        return { status: 429, errCode: 429, errMessage: 'Hệ thống AI đang quá tải, vui lòng chờ vài giây rồi thử lại.' };
    }
    if (code === 'not_found' || status === 404) {
        return { status: 404, errCode: 404, errMessage: 'Không tìm thấy cuộc hội thoại hoặc trợ lý AI.' };
    }
    return { status: 500, errCode: -1, errMessage: rawMsg || 'Lỗi kết nối đến Owllee AI.' };
};

// 1. Lấy thông tin lời chào & câu hỏi gợi ý của Agent
let getAgentInfoService = () => {
    return new Promise(async (resolve, reject) => {
        try {
            const { baseUrl, apiKey, agentId } = getConfig();
            if (!apiKey || !agentId) {
                return resolve({ errCode: 1, errMessage: 'Thiếu cấu hình OWLLEE_API_KEY hoặc OWLLEE_AGENT_ID' });
            }
            const res = await axios.get(`${baseUrl}/agents/${agentId}`, {
                headers: getAuthHeaders(apiKey),
                timeout: 15000
            });
            const payload = res.data || {};
            if (typeof payload.greeting === 'string') {
                payload.greeting = payload.greeting
                    .replace(/<br\s*\/?>/gi, '\n')
                    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
                    .replace(/<[^>]+>/g, '')
                    .trim();
            }
            resolve({ errCode: 0, data: payload });
        } catch (error) {
            reject(mapOwlleeError(error));
        }
    });
};

// 2. Gửi tin nhắn đồng bộ (stream: false)
let sendChatSyncService = ({ content, conversationId, userId = null, guestSessionId = null }) => {
    return new Promise(async (resolve, reject) => {
        try {
            const { baseUrl, apiKey, agentId } = getConfig();
            if (!apiKey || !agentId) {
                return resolve({ errCode: 1, errMessage: 'Thiếu cấu hình OWLLEE_API_KEY hoặc OWLLEE_AGENT_ID' });
            }
            if (conversationId) {
                const check = await verifyConversationOwnership(conversationId, { userId, guestSessionId });
                if (!check.ok) {
                    return reject({ status: check.status, errCode: check.status, errMessage: check.errMessage });
                }
            }
            const body = { content: String(content || '').trim(), stream: false };
            if (conversationId) body.conversation_id = conversationId;
            if (shouldSendTurnCodeContext()) {
                if (userId) {
                    const issued = await issueBotTurnCodeService({ userId, conversationId });
                    body.context_variables = { turn_code: issued.code || '' };
                } else {
                    body.context_variables = { turn_code: '' };
                }
            }

            const res = await axios.post(`${baseUrl}/agents/${agentId}/chat`, body, {
                headers: getAuthHeaders(apiKey),
                timeout: 60000
            });
            resolve({ errCode: 0, data: res.data });
        } catch (error) {
            reject(mapOwlleeError(error));
        }
    });
};

// 3. Mở luồng SSE streaming (stream: true)
let openChatStreamService = async ({ content, conversationId, userId = null, guestSessionId = null }) => {
    const { baseUrl, apiKey, agentId } = getConfig();
    if (!apiKey || !agentId) {
        throw { status: 503, errCode: 1, errMessage: 'Thiếu cấu hình OWLLEE_API_KEY hoặc OWLLEE_AGENT_ID' };
    }
    if (conversationId) {
        const check = await verifyConversationOwnership(conversationId, { userId, guestSessionId });
        if (!check.ok) {
            throw { status: check.status, errCode: check.status, errMessage: check.errMessage };
        }
    }
    const body = { content: String(content || '').trim(), stream: true };
    if (conversationId) body.conversation_id = conversationId;
    if (shouldSendTurnCodeContext()) {
        if (userId) {
            const issued = await issueBotTurnCodeService({ userId, conversationId });
            body.context_variables = { turn_code: issued.code || '' };
        } else {
            body.context_variables = { turn_code: '' };
        }
    }

    try {
        const res = await axios.post(`${baseUrl}/agents/${agentId}/chat`, body, {
            headers: getAuthHeaders(apiKey),
            responseType: 'stream',
            timeout: 120000
        });
        return {
            stream: res.data,
            conversationId: res.headers['x-conversation-id'] || conversationId || ''
        };
    } catch (error) {
        throw mapOwlleeError(error);
    }
};

// 4. Đọc lịch sử tin nhắn của 1 hội thoại từ Owllee (có kiểm tra quyền sở hữu)
let getConversationMessagesService = (conversationId, page = 1, limit = 20, identity = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const check = await verifyConversationOwnership(conversationId, identity);
            if (!check.ok) {
                return reject({ status: check.status, errCode: check.status, errMessage: check.errMessage });
            }
            const { baseUrl, apiKey } = getConfig();
            const res = await axios.get(`${baseUrl}/conversations/${conversationId}/messages`, {
                headers: getAuthHeaders(apiKey),
                params: { page, limit },
                timeout: 15000
            });
            resolve({ errCode: 0, data: res.data });
        } catch (error) {
            reject(mapOwlleeError(error));
        }
    });
};

// 5. Dừng câu trả lời đang stream (có kiểm tra quyền sở hữu)
let stopConversationService = (conversationId, identity = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const check = await verifyConversationOwnership(conversationId, identity);
            if (!check.ok) {
                return reject({ status: check.status, errCode: check.status, errMessage: check.errMessage });
            }
            const { baseUrl, apiKey } = getConfig();
            const res = await axios.post(`${baseUrl}/conversations/${conversationId}/stop`, {}, {
                headers: getAuthHeaders(apiKey),
                timeout: 10000
            });
            resolve({ errCode: 0, data: res.data });
        } catch (error) {
            reject(mapOwlleeError(error));
        }
    });
};

// 6. Lưu / cập nhật ánh xạ conversation_id <-> userId / guestSessionId
let upsertOwlleeSessionService = ({ conversationId, userId = null, guestSessionId = null }) => {
    return new Promise(async (resolve, reject) => {
        try {
            const convId = String(conversationId || '').trim();
            if (!convId) {
                return resolve({ errCode: 1, errMessage: 'Thiếu conversationId' });
            }
            const cleanGuest = guestSessionId ? String(guestSessionId).trim() : null;
            const cleanUserId = userId ? parseInt(userId, 10) : null;

            const existing = await db.OwlleeSession.findOne({
                where: { conversationId: convId },
                raw: false
            });

            if (existing) {
                let changed = false;
                if (cleanUserId && !existing.userId) {
                    existing.userId = cleanUserId;
                    changed = true;
                }
                if (cleanGuest && !existing.guestSessionId) {
                    existing.guestSessionId = cleanGuest;
                    changed = true;
                }
                if (changed) {
                    await existing.save();
                }
                return resolve({ errCode: 0, data: existing.toJSON() });
            }

            const created = await db.OwlleeSession.create({
                conversationId: convId,
                userId: cleanUserId,
                guestSessionId: cleanGuest
            });
            resolve({ errCode: 0, data: created.toJSON() });
        } catch (error) {
            reject(error);
        }
    });
};

// 7. Gán phiên chat vãng lai (userId = null) cho User vừa đăng nhập/đăng ký
let claimOwlleeSessionService = ({ conversationId = null, guestSessionId = null, userId }) => {
    return new Promise(async (resolve, reject) => {
        try {
            const cleanUserId = parseInt(userId, 10);
            if (Number.isNaN(cleanUserId)) {
                return resolve({ errCode: 1, errMessage: 'Thiếu userId hợp lệ' });
            }
            const convId = conversationId ? String(conversationId).trim() : null;
            const guestId = guestSessionId ? String(guestSessionId).trim() : null;
            if (!convId && !guestId) {
                return resolve({ errCode: 1, errMessage: 'Cần conversation_id hoặc guest_session_id' });
            }

            let claimedCount = 0;
            if (convId) {
                const session = await db.OwlleeSession.findOne({
                    where: { conversationId: convId },
                    raw: false
                });
                if (session && !session.userId) {
                    // Nếu phiên đã gắn guestSessionId thì phải khớp guestId mới cho claim
                    if (!session.guestSessionId || !guestId || session.guestSessionId === guestId) {
                        session.userId = cleanUserId;
                        if (guestId && !session.guestSessionId) {
                            session.guestSessionId = guestId;
                        }
                        await session.save();
                        claimedCount += 1;
                    }
                } else if (!session) {
                    await db.OwlleeSession.create({
                        conversationId: convId,
                        userId: cleanUserId,
                        guestSessionId: guestId
                    });
                    claimedCount += 1;
                }
            }

            if (guestId) {
                const [affected] = await db.OwlleeSession.update(
                    { userId: cleanUserId },
                    { where: { guestSessionId: guestId, userId: null } }
                );
                claimedCount += affected;
            }

            resolve({
                errCode: 0,
                errMessage: 'OK',
                data: { userId: cleanUserId, conversationId: convId, claimedCount }
            });
        } catch (error) {
            reject(error);
        }
    });
};

// Helper: Kiểm tra quyền sở hữu conversationId theo userId / guestSessionId trong bảng OwlleeSessions
const verifyConversationOwnership = async (conversationId, { userId = null, guestSessionId = null } = {}) => {
    const convId = String(conversationId || '').trim();
    if (!convId) return { ok: false, status: 400, errMessage: 'Thiếu conversationId' };

    const session = await db.OwlleeSession.findOne({
        where: { conversationId: convId },
        raw: true
    });
    // Nếu chưa có bản ghi ánh xạ trong DB (VD: phiên tạo trước khi bật OwlleeSessions) -> không chặn cứng nhưng chỉ cho phép khi có định danh
    if (!session) {
        return { ok: true, session: null };
    }
    if (session.userId) {
        if (userId && Number(session.userId) === Number(userId)) {
            return { ok: true, session };
        }
        return { ok: false, status: 403, errMessage: 'Bạn không có quyền thao tác trên cuộc hội thoại này.' };
    }
    if (session.guestSessionId) {
        if (guestSessionId && session.guestSessionId === guestSessionId) {
            return { ok: true, session };
        }
        return { ok: false, status: 403, errMessage: 'Bạn không có quyền thao tác trên cuộc hội thoại này.' };
    }
    return { ok: true, session };
};

// 8. Lấy danh sách hội thoại của Agent (lọc đúng theo userId / guestSessionId của người gọi)
let listConversationsService = ({ userId = null, guestSessionId = null, page = 1, limit = 20, name = '' } = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const { baseUrl, apiKey, agentId } = getConfig();
            if (!apiKey || !agentId) {
                return resolve({ errCode: 1, errMessage: 'Thiếu cấu hình OWLLEE_API_KEY hoặc OWLLEE_AGENT_ID' });
            }

            // Lấy danh sách conversationId thuộc đúng người dùng hiện tại để tránh lộ hội thoại người khác
            const sessionWhere = userId
                ? { userId: parseInt(userId, 10) }
                : guestSessionId
                    ? { guestSessionId: String(guestSessionId).trim(), userId: null }
                    : null;

            if (!sessionWhere) {
                return resolve({ errCode: 0, data: { data: [], total: 0, page: Number(page), limit: Number(limit) } });
            }

            const ownedRows = await db.OwlleeSession.findAll({
                where: sessionWhere,
                attributes: ['conversationId'],
                raw: true
            });
            const ownedSet = new Set(ownedRows.map((r) => r.conversationId));
            if (ownedSet.size === 0) {
                return resolve({ errCode: 0, data: { data: [], total: 0, page: Number(page), limit: Number(limit) } });
            }

            const params = { page: 1, limit: 100 };
            if (name && String(name).trim()) params.name = String(name).trim();

            const res = await axios.get(`${baseUrl}/agents/${agentId}/conversations`, {
                headers: getAuthHeaders(apiKey),
                params,
                timeout: 15000
            });

            const allItems = Array.isArray(res.data?.data) ? res.data.data : [];
            const filtered = allItems.filter((item) => ownedSet.has(item.id));
            const safePage = Math.max(1, parseInt(page, 10) || 1);
            const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
            const start = (safePage - 1) * safeLimit;
            const paged = filtered.slice(start, start + safeLimit);

            resolve({
                errCode: 0,
                data: {
                    data: paged,
                    total: filtered.length,
                    page: safePage,
                    limit: safeLimit
                }
            });
        } catch (error) {
            reject(mapOwlleeError(error));
        }
    });
};

// 9. Đổi tên cuộc hội thoại (PATCH /conversations/{conversation_id})
let renameConversationService = (conversationId, name, identity = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const cleanName = String(name || '').trim();
            if (!cleanName || cleanName.length > 200) {
                return resolve({ errCode: 1, errMessage: 'Tên cuộc hội thoại phải từ 1 đến 200 ký tự.' });
            }
            const check = await verifyConversationOwnership(conversationId, identity);
            if (!check.ok) {
                return resolve({ errCode: check.status, errMessage: check.errMessage });
            }

            const { baseUrl, apiKey } = getConfig();
            const res = await axios.patch(
                `${baseUrl}/conversations/${conversationId}`,
                { name: cleanName },
                { headers: getAuthHeaders(apiKey), timeout: 15000 }
            );
            resolve({ errCode: 0, data: res.data });
        } catch (error) {
            reject(mapOwlleeError(error));
        }
    });
};

// 10. Xóa cuộc hội thoại (DELETE /conversations/{conversation_id})
let deleteConversationService = (conversationId, identity = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const check = await verifyConversationOwnership(conversationId, identity);
            if (!check.ok) {
                return resolve({ errCode: check.status, errMessage: check.errMessage });
            }

            const { baseUrl, apiKey } = getConfig();
            const res = await axios.delete(`${baseUrl}/conversations/${conversationId}`, {
                headers: getAuthHeaders(apiKey),
                timeout: 15000
            });
            await db.OwlleeSession.destroy({ where: { conversationId: String(conversationId).trim() } });
            resolve({ errCode: 0, data: res.data });
        } catch (error) {
            reject(mapOwlleeError(error));
        }
    });
};

// 11. Tải tệp đính kèm lên cuộc hội thoại (stream trực tiếp multipart/form-data sang Owllee)
let uploadAttachmentStreamService = async (conversationId, reqStream, headers = {}, identity = {}) => {
    const check = await verifyConversationOwnership(conversationId, identity);
    if (!check.ok) {
        throw { status: check.status, errCode: check.status, errMessage: check.errMessage };
    }
    const { baseUrl, apiKey } = getConfig();
    if (!apiKey) {
        throw { status: 503, errCode: 1, errMessage: 'Thiếu cấu hình OWLLEE_API_KEY' };
    }

    const forwardHeaders = {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': headers['content-type']
    };
    if (headers['content-length']) {
        forwardHeaders['Content-Length'] = headers['content-length'];
    }

    try {
        const res = await axios.post(
            `${baseUrl}/conversations/${conversationId}/attachments`,
            reqStream,
            {
                headers: forwardHeaders,
                maxBodyLength: Infinity,
                maxContentLength: Infinity,
                timeout: 60000
            }
        );
        return { errCode: 0, data: res.data };
    } catch (error) {
        throw mapOwlleeError(error);
    }
};

// 12. Tải về tệp do Agent tạo (stream binary từ GET /files/{file_id})
let downloadFileStreamService = async (fileId) => {
    const { baseUrl, apiKey } = getConfig();
    if (!apiKey) {
        throw { status: 503, errCode: 1, errMessage: 'Thiếu cấu hình OWLLEE_API_KEY' };
    }
    try {
        const res = await axios.get(`${baseUrl}/files/${fileId}`, {
            headers: { Authorization: `Bearer ${apiKey}` },
            responseType: 'stream',
            timeout: 60000
        });
        return {
            stream: res.data,
            contentType: res.headers['content-type'] || 'application/octet-stream',
            contentDisposition: res.headers['content-disposition'] || null,
            contentLength: res.headers['content-length'] || null
        };
    } catch (error) {
        throw mapOwlleeError(error);
    }
};

module.exports = {
    getAgentInfoService,
    sendChatSyncService,
    openChatStreamService,
    getConversationMessagesService,
    stopConversationService,
    upsertOwlleeSessionService,
    claimOwlleeSessionService,
    listConversationsService,
    renameConversationService,
    deleteConversationService,
    uploadAttachmentStreamService,
    downloadFileStreamService,
    issueBotTurnCodeService
};
