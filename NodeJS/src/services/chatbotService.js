import db from "../../models/index";
import owlleeService from "./owlleeService";

const saveMessage = (data) => {
    return new Promise(async (resolve) => {
        try {
            if (!data.userId || !data.sessionId || !data.role || !data.content) {
                resolve({ errCode: 1, errMessage: 'Missing required parameters' });
            } else {
                await db.Chatbot.create({
                    userId: data.userId,
                    sessionId: data.sessionId,
                    role: data.role,
                    content: data.content,
                    deletedByUser: false
                });
                resolve({ errCode: 0, errMessage: 'Message saved' });
            }
        } catch (e) {
            console.log(e);
            resolve({ errCode: -1, errMessage: 'Error from service saveMessage: ' + e.message });
        }
    });
};

const getChatSessions = (userId) => {
    return new Promise(async (resolve) => {
        try {
            if (!userId) {
                resolve({ errCode: 1, errMessage: 'Missing required parameters' });
            } else {
                let sessions = await db.Chatbot.findAll({
                    where: { userId, deletedByUser: false },
                    attributes: ['sessionId', 'createdAt', 'content'],
                    order: [['createdAt', 'DESC']]
                });

                const uniqueSessions = [];
                const seen = new Set();
                for (const s of sessions) {
                    if (!seen.has(s.sessionId)) {
                        seen.add(s.sessionId);
                        uniqueSessions.push({
                            sessionId: s.sessionId,
                            lastMessage: s.content,
                            createdAt: s.createdAt
                        });
                    }
                }

                resolve({ errCode: 0, data: uniqueSessions });
            }
        } catch (e) {
            console.log(e);
            resolve({ errCode: -1, errMessage: 'Error from service: ' + e.message });
        }
    });
};

const getChatHistory = (userId, sessionId) => {
    return new Promise(async (resolve) => {
        try {
            if (!userId || !sessionId) {
                resolve({ errCode: 1, errMessage: 'Missing required parameters' });
            } else {
                let history = await db.Chatbot.findAll({
                    where: { userId, sessionId, deletedByUser: false },
                    order: [['createdAt', 'ASC']]
                });
                resolve({ errCode: 0, data: history });
            }
        } catch (e) {
            console.log(e);
            resolve({ errCode: -1, errMessage: 'Error from service: ' + e.message });
        }
    });
};

// Map sessionId phía web -> conversation_id phía Owllee (lưu tạm theo phiên chạy)
const owlleeConversationMap = new Map();

// Chuyển toàn bộ AI Chat sang nền tảng Owllee (đã bỏ luồng Gemini Chat cũ; vẫn giữ nguyên searchService dùng Gemini)
const handleChatWithAI = async (userQuery, language = 'vi', history = [], io = null, userId = null, sessionId = null) => {
    try {
        if (io && userId) {
            io.to(`user_room_${userId}`).emit('ai_typing_start', { sessionId });
        }

        const existingConvId = sessionId ? owlleeConversationMap.get(sessionId) : undefined;
        const result = await owlleeService.sendChatSyncService({
            content: userQuery,
            conversationId: existingConvId
        });

        const replyText = result?.data?.content || 'Xin lỗi, tôi chưa nhận được phản hồi từ Trợ lý AI.';
        if (sessionId && result?.data?.conversation_id) {
            owlleeConversationMap.set(sessionId, result.data.conversation_id);
        }

        if (io && userId) {
            io.to(`user_room_${userId}`).emit('ai_response_chunk', {
                sessionId,
                chunk: replyText,
                isDone: true
            });
        }

        return replyText;
    } catch (error) {
        console.error('>>> [Owllee Chat Fallback Error]:', error?.errMessage || error?.message || error);
        if (io && userId) {
            io.to(`user_room_${userId}`).emit('ai_response_chunk', {
                sessionId,
                chunk: '',
                isDone: true
            });
        }
        return error?.errMessage || 'Xin lỗi, Trợ lý AI tạm thời đang bận. Bạn vui lòng thử lại sau!';
    }
};

const deleteChatSession = (userId, sessionId) => {
    return new Promise(async (resolve) => {
        try {
            if (!userId || !sessionId) {
                resolve({ errCode: 1, errMessage: 'Missing required parameters' });
            } else {
                owlleeConversationMap.delete(sessionId);
                await db.Chatbot.update({ deletedByUser: true }, {
                    where: { userId, sessionId }
                });
                resolve({ errCode: 0, errMessage: 'Chat session deleted' });
            }
        } catch (e) {
            console.log(e);
            resolve({ errCode: -1, errMessage: 'Error from service: ' + e.message });
        }
    });
};

module.exports = {
    handleChatWithAI,
    saveMessage,
    getChatSessions,
    getChatHistory,
    deleteChatSession
};
