import owlleeService from '../services/owlleeService';

let handleGetAgentInfo = async (req, res) => {
    try {
        let response = await owlleeService.getAgentInfoService();
        return res.status(200).json(response);
    } catch (error) {
        console.log('[OWLLEE AGENT INFO ERROR]', error);
        return res.status(error.status || 200).json({
            errCode: error.errCode || -1,
            errMessage: error.errMessage || 'Error from server'
        });
    }
};

let handleChat = async (req, res) => {
    try {
        let { content, conversation_id, stream = true } = req.body || {};
        if (!content || !String(content).trim()) {
            return res.status(200).json({
                errCode: 1,
                errMessage: 'Nội dung tin nhắn không được để trống'
            });
        }

        const userId = req.user?.id || null;
        const guestSessionId = req.headers['x-guest-session-id'] || null;

        // Chế độ JSON đồng bộ (stream: false)
        if (stream === false) {
            let response = await owlleeService.sendChatSyncService({
                content,
                conversationId: conversation_id,
                userId,
                guestSessionId
            });
            const resolvedConvId = response?.data?.conversation_id || conversation_id;
            if (resolvedConvId) {
                owlleeService.upsertOwlleeSessionService({
                    conversationId: resolvedConvId,
                    userId,
                    guestSessionId
                }).catch((e) => console.log('[OWLLEE SESSION UPSERT WARN]', e?.message));
            }
            return res.status(200).json(response);
        }

        // Chế độ SSE Streaming (mặc định — pipe trực tiếp từng chữ từ Owllee về ReactJS)
        const { stream: owlleeStream, conversationId } = await owlleeService.openChatStreamService({
            content,
            conversationId: conversation_id,
            userId,
            guestSessionId
        });

        if (conversationId) {
            owlleeService.upsertOwlleeSessionService({
                conversationId,
                userId,
                guestSessionId
            }).catch((e) => console.log('[OWLLEE SESSION UPSERT WARN]', e?.message));
        }

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.setHeader('Access-Control-Expose-Headers', 'X-Conversation-Id');
        if (conversationId) {
            res.setHeader('X-Conversation-Id', conversationId);
        }

        owlleeStream.on('error', (err) => {
            console.log('[OWLLEE STREAM ERROR]', err?.message || err);
            if (!res.writableEnded) {
                res.write(`event: error\ndata: ${JSON.stringify({ message: 'Luồng trả lời bị gián đoạn.' })}\n\n`);
                res.end();
            }
        });

        req.on('close', () => {
            if (owlleeStream && typeof owlleeStream.destroy === 'function') {
                owlleeStream.destroy();
            }
        });

        owlleeStream.pipe(res);
    } catch (error) {
        console.log('[OWLLEE CHAT ERROR]', error);
        if (!res.headersSent) {
            return res.status(error.status || 500).json({
                errCode: error.errCode || -1,
                errMessage: error.errMessage || 'Error from server'
            });
        }
        if (!res.writableEnded) {
            res.end();
        }
    }
};

let handleGetConversationMessages = async (req, res) => {
    try {
        let { conversationId } = req.params;
        let { page = 1, limit = 20 } = req.query;
        if (!conversationId) {
            return res.status(200).json({ errCode: 1, errMessage: 'Thiếu conversationId' });
        }
        const identity = {
            userId: req.user?.id || null,
            guestSessionId: req.headers['x-guest-session-id'] || null
        };
        let response = await owlleeService.getConversationMessagesService(conversationId, page, limit, identity);
        return res.status(200).json(response);
    } catch (error) {
        console.log('[OWLLEE MESSAGES ERROR]', error);
        return res.status(error.status || 200).json({
            errCode: error.errCode || -1,
            errMessage: error.errMessage || 'Error from server'
        });
    }
};

let handleStopConversation = async (req, res) => {
    try {
        let { conversationId } = req.params;
        if (!conversationId) {
            return res.status(200).json({ errCode: 1, errMessage: 'Thiếu conversationId' });
        }
        const identity = {
            userId: req.user?.id || null,
            guestSessionId: req.headers['x-guest-session-id'] || null
        };
        let response = await owlleeService.stopConversationService(conversationId, identity);
        return res.status(200).json(response);
    } catch (error) {
        console.log('[OWLLEE STOP ERROR]', error);
        return res.status(error.status || 200).json({
            errCode: error.errCode || -1,
            errMessage: error.errMessage || 'Error from server'
        });
    }
};

let handleClaimSession = async (req, res) => {
    try {
        if (!req.user || !req.user.id) {
            return res.status(401).json({
                errCode: 401,
                errMessage: 'Vui lòng đăng nhập để đồng bộ phiên trò chuyện.'
            });
        }
        const conversationId = req.body?.conversation_id || req.body?.conversationId || null;
        const guestSessionId =
            req.body?.guest_session_id ||
            req.body?.guestSessionId ||
            req.headers['x-guest-session-id'] ||
            null;

        let response = await owlleeService.claimOwlleeSessionService({
            conversationId,
            guestSessionId,
            userId: req.user.id
        });
        return res.status(200).json(response);
    } catch (error) {
        console.log('[OWLLEE CLAIM SESSION ERROR]', error);
        return res.status(200).json({
            errCode: -1,
            errMessage: error.errMessage || 'Error from server'
        });
    }
};

let handleListConversations = async (req, res) => {
    try {
        const userId = req.user?.id || null;
        const guestSessionId = req.headers['x-guest-session-id'] || null;
        const { page = 1, limit = 20, name = '' } = req.query;

        let response = await owlleeService.listConversationsService({
            userId,
            guestSessionId,
            page,
            limit,
            name
        });
        return res.status(200).json(response);
    } catch (error) {
        console.log('[OWLLEE LIST CONVERSATIONS ERROR]', error);
        return res.status(error.status || 200).json({
            errCode: error.errCode || -1,
            errMessage: error.errMessage || 'Error from server'
        });
    }
};

let handleRenameConversation = async (req, res) => {
    try {
        const { conversationId } = req.params;
        const { name } = req.body || {};
        const identity = {
            userId: req.user?.id || null,
            guestSessionId: req.headers['x-guest-session-id'] || null
        };
        let response = await owlleeService.renameConversationService(conversationId, name, identity);
        return res.status(200).json(response);
    } catch (error) {
        console.log('[OWLLEE RENAME CONVERSATION ERROR]', error);
        return res.status(error.status || 200).json({
            errCode: error.errCode || -1,
            errMessage: error.errMessage || 'Error from server'
        });
    }
};

let handleDeleteConversation = async (req, res) => {
    try {
        const { conversationId } = req.params;
        const identity = {
            userId: req.user?.id || null,
            guestSessionId: req.headers['x-guest-session-id'] || null
        };
        let response = await owlleeService.deleteConversationService(conversationId, identity);
        return res.status(200).json(response);
    } catch (error) {
        console.log('[OWLLEE DELETE CONVERSATION ERROR]', error);
        return res.status(error.status || 200).json({
            errCode: error.errCode || -1,
            errMessage: error.errMessage || 'Error from server'
        });
    }
};

let handleUploadAttachment = async (req, res) => {
    try {
        const { conversationId } = req.params;
        const contentType = req.headers['content-type'] || '';
        if (!contentType.includes('multipart/form-data')) {
            return res.status(400).json({
                errCode: 1,
                errMessage: 'Vui lòng gửi tệp dưới dạng multipart/form-data (trường file).'
            });
        }
        const identity = {
            userId: req.user?.id || null,
            guestSessionId: req.headers['x-guest-session-id'] || null
        };
        let response = await owlleeService.uploadAttachmentStreamService(
            conversationId,
            req,
            req.headers,
            identity
        );
        return res.status(200).json(response);
    } catch (error) {
        console.log('[OWLLEE UPLOAD ATTACHMENT ERROR]', error);
        return res.status(error.status || 200).json({
            errCode: error.errCode || -1,
            errMessage: error.errMessage || 'Error from server'
        });
    }
};

let handleDownloadFile = async (req, res) => {
    try {
        const { fileId } = req.params;
        if (!fileId) {
            return res.status(400).json({ errCode: 1, errMessage: 'Thiếu fileId' });
        }
        const { stream, contentType, contentDisposition, contentLength } =
            await owlleeService.downloadFileStreamService(fileId);

        res.setHeader('Content-Type', contentType);
        if (contentDisposition) res.setHeader('Content-Disposition', contentDisposition);
        if (contentLength) res.setHeader('Content-Length', contentLength);

        stream.on('error', (err) => {
            console.log('[OWLLEE DOWNLOAD STREAM ERROR]', err?.message || err);
            if (!res.headersSent) {
                res.status(500).json({ errCode: -1, errMessage: 'Lỗi tải tệp từ Owllee.' });
            } else if (!res.writableEnded) {
                res.end();
            }
        });
        stream.pipe(res);
    } catch (error) {
        console.log('[OWLLEE DOWNLOAD FILE ERROR]', error);
        if (!res.headersSent) {
            return res.status(error.status || 404).json({
                errCode: error.errCode || -1,
                errMessage: error.errMessage || 'Không tìm thấy tệp.'
            });
        }
    }
};

module.exports = {
    handleGetAgentInfo,
    handleChat,
    handleGetConversationMessages,
    handleStopConversation,
    handleClaimSession,
    handleListConversations,
    handleRenameConversation,
    handleDeleteConversation,
    handleUploadAttachment,
    handleDownloadFile
};
