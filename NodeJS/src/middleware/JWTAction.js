import jwt from "jsonwebtoken";
import crypto from "crypto";
require("dotenv").config();

const getBotTurnAesKey = () => {
    const rawSecret = process.env.BOT_TURN_CODE_SECRET || process.env.JWT_SECRET || "bookingcare_default_secret";
    return crypto.createHash("sha256").update(String(rawSecret)).digest();
};

const encryptBotTurnCode = ({ userId, nonce, conversationId = null, expiresAtMs }) => {
    const key = getBotTurnAesKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const plaintext = JSON.stringify({
        u: Number(userId),
        n: String(nonce),
        c: conversationId ? String(conversationId) : null,
        exp: Number(expiresAtMs)
    });
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `tc_enc_${iv.toString("base64url")}.${authTag.toString("base64url")}.${encrypted.toString("base64url")}`;
};

const decryptBotTurnCode = (turnCode) => {
    try {
        const raw = String(turnCode || "").trim();
        if (!raw.startsWith("tc_enc_")) return null;
        const parts = raw.slice(7).split(".");
        if (parts.length !== 3) return null;

        const key = getBotTurnAesKey();
        const iv = Buffer.from(parts[0], "base64url");
        const authTag = Buffer.from(parts[1], "base64url");
        const ciphertext = Buffer.from(parts[2], "base64url");
        if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) return null;

        const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
        decipher.setAuthTag(authTag);
        const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
        const parsed = JSON.parse(decrypted);

        if (!parsed || !parsed.u || !parsed.n || !parsed.exp) return null;
        if (Date.now() > Number(parsed.exp)) return null;

        return {
            userId: Number(parsed.u),
            nonce: String(parsed.n),
            conversationId: parsed.c || null,
            expiresAtMs: Number(parsed.exp)
        };
    } catch (e) {
        return null;
    }
};

const createJWT = (payload) => {
    let key = process.env.JWT_SECRET;
    let token = null;
    try {
        token = jwt.sign(payload, key, {
            expiresIn: process.env.JWT_EXPIRES_IN
        });
    } catch (e) {
        console.log(e);
    }
    return token;
};

const verifyToken = (token) => {
    let key = process.env.JWT_SECRET;
    let data = null;
    try {
        data = jwt.verify(token, key);
    } catch (e) {
        // console.log(e);
    }
    return data;
};

// REFRESH TOKEN FUNCTIONS

const createRefreshToken = (payload) => {
    let key = process.env.JWT_REFRESH_SECRET;
    let token = null;
    try {
        token = jwt.sign(payload, key, {
            expiresIn: process.env.JWT_REFRESH_EXPIRES_IN
        });
    } catch (e) {
        console.log(e);
    }
    return token;
};

const verifyRefreshToken = (token) => {
    let key = process.env.JWT_REFRESH_SECRET;
    let data = null;
    try {
        data = jwt.verify(token, key);
    } catch (e) {
        // console.log(e);
    }
    return data;
};

const verifyTokenOrThrow = (token) => {
    let key = process.env.JWT_SECRET;
    // Let it throw so the caller can catch TokenExpiredError or JsonWebTokenError
    return jwt.verify(token, key);
};

// SHORT-LIVED BOT TURN TOKEN (OAuth2 exchange_turn_code pattern)
const createBotTurnToken = (payload, ttlSeconds = 60) => {
    let key = process.env.JWT_SECRET;
    let token = null;
    try {
        token = jwt.sign(
            { ...payload, scope: "bot_turn" },
            key,
            { expiresIn: Number(ttlSeconds) || 60 }
        );
    } catch (e) {
        console.log(e);
    }
    return token;
};

const verifyBotTurnToken = (token) => {
    let key = process.env.JWT_SECRET;
    try {
        const data = jwt.verify(token, key);
        if (data && data.scope === "bot_turn" && data.id) {
            return data;
        }
        return null;
    } catch (e) {
        return null;
    }
};

export default {
    createJWT,
    verifyToken,
    verifyTokenOrThrow,
    createRefreshToken,
    verifyRefreshToken,
    createBotTurnToken,
    verifyBotTurnToken,
    encryptBotTurnCode,
    decryptBotTurnCode
};
