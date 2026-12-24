import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import MarkdownIt from 'markdown-it';
import './OwlleeChatWidget.scss';

const mdParser = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: true,
    breaks: true
});

// Mở mọi link (VD: link thanh toán PayOS) trong tab mới an toàn
const defaultLinkOpen =
    mdParser.renderer.rules.link_open ||
    ((tokens, idx, options, env, self) => self.renderToken(tokens, idx, options));
mdParser.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    tokens[idx].attrSet('target', '_blank');
    tokens[idx].attrSet('rel', 'noopener noreferrer');
    return defaultLinkOpen(tokens, idx, options, env, self);
};

const HIDDEN_PREFIXES = ['/login', '/register', '/reset-password', '/system'];
const STORAGE_CONV_KEY = 'owllee_conversation_id';
const STORAGE_GUEST_KEY = 'owllee_guest_session_id';

const getBackendUrl = () =>
    (process.env.REACT_APP_BACKEND_URL || 'http://localhost:2004').replace(/\/$/, '');

const generateSecureGuestId = () => {
    if (typeof window !== 'undefined' && window.crypto) {
        if (typeof window.crypto.randomUUID === 'function') {
            return `guest_${window.crypto.randomUUID()}`;
        }
        if (typeof window.crypto.getRandomValues === 'function') {
            const bytes = new Uint8Array(16);
            window.crypto.getRandomValues(bytes);
            const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
            return `guest_${hex}`;
        }
    }
    return `guest_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

const getOrCreateGuestId = () => {
    let id = localStorage.getItem(STORAGE_GUEST_KEY);
    if (!id) {
        id = generateSecureGuestId();
        localStorage.setItem(STORAGE_GUEST_KEY, id);
    }
    return id;
};

const splitSuggestions = (rawText) => {
    const text = String(rawText || '');
    const fullMatch = text.match(/\[SUGGESTIONS\]([\s\S]*?)\[\/SUGGESTIONS\]/i);
    if (fullMatch) {
        const cleanText = text.replace(fullMatch[0], '').trim();
        const suggestions = fullMatch[1]
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 4);
        return { cleanText, suggestions };
    }
    // Ẩn đoạn thẻ [SUGGESTIONS]... đang stream dở để không hiện chữ thô trên UI
    const partialIdx = text.search(/\[SUGGESTIONS/i);
    if (partialIdx !== -1) {
        return { cleanText: text.slice(0, partialIdx).trim(), suggestions: [] };
    }
    return { cleanText: text, suggestions: [] };
};

const parseSsePayload = (dataStr) => {
    if (!dataStr) return { text: '', isCumulative: false, raw: null };
    try {
        const parsed = JSON.parse(dataStr);
        if (typeof parsed === 'string') {
            return { text: parsed, isCumulative: false, raw: parsed };
        }
        const text =
            parsed.content ??
            parsed.delta ??
            parsed.text ??
            parsed.answer ??
            parsed.message ??
            '';
        // Owllee Public API v1 gửi nội dung cộng dồn (cumulative) kèm trường _id trong mỗi event: message
        const isCumulative = Boolean(parsed._id && typeof parsed.content === 'string');
        return { text, isCumulative, raw: parsed };
    } catch {
        return { text: dataStr, isCumulative: false, raw: null };
    }
};

const OwlleeChatWidget = () => {
    const location = useLocation();
    const [isOpen, setIsOpen] = useState(false);
    const [isExpanded, setIsExpanded] = useState(false);
    const [agentInfo, setAgentInfo] = useState({
        name: 'Trợ lý AI BookingCare',
        greeting:
            'Xin chào! Tôi là Trợ lý AI của BookingCare. Tôi có thể giúp bạn tìm bác sĩ, gợi ý chuyên khoa, kiểm tra lịch trống và hỗ trợ đặt lịch khám.',
        suggested_questions: [
            'Tìm bác sĩ chuyên khoa Tim mạch ở Hà Nội',
            'Đau dạ dày, ợ chua nên khám chuyên khoa nào?',
            'Ở Hà Nội hôm nay có bác sĩ Tiêu hóa nào còn lịch trống không?',
            'Hướng dẫn quy trình đặt lịch khám và thanh toán'
        ]
    });
    const [messages, setMessages] = useState([]);
    const [input, setInput] = useState('');
    const [isStreaming, setIsStreaming] = useState(false);
    const [conversationId, setConversationId] = useState(
        () => localStorage.getItem(STORAGE_CONV_KEY) || ''
    );
    const [agentLoaded, setAgentLoaded] = useState(false);
    const [isLoadingHistory, setIsLoadingHistory] = useState(false);
    const [showHistory, setShowHistory] = useState(false);
    const [conversations, setConversations] = useState([]);
    const [isLoadingConversations, setIsLoadingConversations] = useState(false);

    const messagesEndRef = useRef(null);
    const abortControllerRef = useRef(null);
    const lastClaimedKeyRef = useRef('');
    const loadedConvRef = useRef('');

    const buildAuthHeaders = (includeJson = false) => {
        const headers = {
            'x-guest-session-id': getOrCreateGuestId()
        };
        if (includeJson) headers['Content-Type'] = 'application/json';
        const jwtToken = localStorage.getItem('token');
        if (jwtToken) headers.Authorization = `Bearer ${jwtToken}`;
        return headers;
    };

    const loadConversationMessages = async (targetConvId) => {
        if (!targetConvId) return;
        setIsLoadingHistory(true);
        try {
            const res = await fetch(
                `${getBackendUrl()}/api/owllee/conversations/${targetConvId}/messages?page=1&limit=50`,
                { headers: buildAuthHeaders() }
            );
            if (res.status === 403 || res.status === 404) {
                // Phiên thuộc tài khoản khác hoặc đã bị xóa -> reset sạch
                setConversationId('');
                setMessages([]);
                localStorage.removeItem(STORAGE_CONV_KEY);
                loadedConvRef.current = '';
                return;
            }
            const json = await res.json();
            const rawList = Array.isArray(json?.data?.data) ? json.data.data : [];
            const mapped = rawList.map((m, idx) => ({
                id: m.id || `hist_${idx}_${Date.now()}`,
                role: m.role === 'user' ? 'user' : 'assistant',
                content: m.content || ''
            }));
            setMessages(mapped);
            loadedConvRef.current = targetConvId;
        } catch (err) {
            console.log('[OwlleeWidget] Load messages error:', err?.message);
        } finally {
            setIsLoadingHistory(false);
        }
    };

    const loadConversations = async () => {
        setIsLoadingConversations(true);
        try {
            const res = await fetch(
                `${getBackendUrl()}/api/owllee/conversations?page=1&limit=30`,
                { headers: buildAuthHeaders() }
            );
            const json = await res.json();
            const list = Array.isArray(json?.data?.data) ? json.data.data : [];
            setConversations(list);
        } catch (err) {
            console.log('[OwlleeWidget] Load conversations error:', err?.message);
        } finally {
            setIsLoadingConversations(false);
        }
    };

    const handleSelectConversation = async (conv) => {
        if (!conv?.id) return;
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
            setIsStreaming(false);
        }
        setConversationId(conv.id);
        localStorage.setItem(STORAGE_CONV_KEY, conv.id);
        setShowHistory(false);
        await loadConversationMessages(conv.id);
    };

    const handleRenameConversation = async (e, conv) => {
        e.stopPropagation();
        const nextName = window.prompt('Nhập tên mới cho cuộc trò chuyện:', conv.name || '');
        if (!nextName || !nextName.trim()) return;
        try {
            const res = await fetch(
                `${getBackendUrl()}/api/owllee/conversations/${conv.id}`,
                {
                    method: 'PATCH',
                    headers: buildAuthHeaders(true),
                    body: JSON.stringify({ name: nextName.trim() })
                }
            );
            const json = await res.json();
            if (json?.errCode === 0) {
                setConversations((prev) =>
                    prev.map((c) => (c.id === conv.id ? { ...c, name: nextName.trim() } : c))
                );
            }
        } catch (err) {
            console.log('[OwlleeWidget] Rename error:', err?.message);
        }
    };

    const handleDeleteConversation = async (e, conv) => {
        e.stopPropagation();
        if (!window.confirm(`Xóa cuộc trò chuyện "${conv.name || 'Không tên'}"?`)) return;
        try {
            const res = await fetch(
                `${getBackendUrl()}/api/owllee/conversations/${conv.id}`,
                { method: 'DELETE', headers: buildAuthHeaders() }
            );
            const json = await res.json();
            if (json?.errCode === 0) {
                setConversations((prev) => prev.filter((c) => c.id !== conv.id));
                if (conv.id === conversationId) {
                    setConversationId('');
                    setMessages([]);
                    localStorage.removeItem(STORAGE_CONV_KEY);
                    loadedConvRef.current = '';
                }
            }
        } catch (err) {
            console.log('[OwlleeWidget] Delete error:', err?.message);
        }
    };

    const handleToggleHistory = () => {
        const next = !showHistory;
        setShowHistory(next);
        if (next) {
            loadConversations();
        }
    };

    const shouldHide = HIDDEN_PREFIXES.some((prefix) =>
        location.pathname.startsWith(prefix)
    );

    // Tự động gán phiên chat vãng lai cho tài khoản ngay khi người dùng đăng nhập/đăng ký
    useEffect(() => {
        const jwtToken = localStorage.getItem('token');
        const guestId = localStorage.getItem(STORAGE_GUEST_KEY);
        if (!jwtToken || (!conversationId && !guestId)) return;

        const claimSignature = `${conversationId || ''}|${guestId || ''}|${jwtToken.slice(-12)}`;
        if (lastClaimedKeyRef.current === claimSignature) return;
        lastClaimedKeyRef.current = claimSignature;

        fetch(`${getBackendUrl()}/api/owllee/claim-session`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${jwtToken}`,
                ...(guestId ? { 'x-guest-session-id': guestId } : {})
            },
            body: JSON.stringify({
                conversation_id: conversationId || undefined,
                guest_session_id: guestId || undefined
            })
        }).catch(() => {
            lastClaimedKeyRef.current = '';
        });
    }, [location.pathname, conversationId, isOpen]);

    useEffect(() => {
        if (!isOpen || agentLoaded) return;
        let cancelled = false;
        const loadAgent = async () => {
            try {
                const res = await fetch(`${getBackendUrl()}/api/owllee/agent-info`);
                const json = await res.json();
                if (!cancelled && json?.errCode === 0 && json.data) {
                    setAgentInfo((prev) => ({
                        name: json.data.name || prev.name,
                        greeting: json.data.greeting || prev.greeting,
                        suggested_questions:
                            Array.isArray(json.data.suggested_questions) &&
                            json.data.suggested_questions.length > 0
                                ? json.data.suggested_questions
                                : prev.suggested_questions
                    }));
                }
            } catch (err) {
                console.log('[OwlleeWidget] Fallback agent info:', err?.message);
            } finally {
                if (!cancelled) setAgentLoaded(true);
            }
        };
        loadAgent();
        return () => {
            cancelled = true;
        };
    }, [isOpen, agentLoaded]);

    // Tự động nạp lại lịch sử tin nhắn khi mở Widget sau F5 / reload
    useEffect(() => {
        if (!isOpen || !conversationId || isStreaming) return;
        if (loadedConvRef.current === conversationId && messages.length > 0) return;
        loadConversationMessages(conversationId);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, conversationId]);

    useEffect(() => {
        if (messagesEndRef.current) {
            messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
        }
    }, [messages, isStreaming]);

    if (shouldHide) {
        return null;
    }

    const handleNewChat = () => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
        }
        setIsStreaming(false);
        setShowHistory(false);
        setMessages([]);
        setConversationId('');
        loadedConvRef.current = '';
        localStorage.removeItem(STORAGE_CONV_KEY);
    };

    const handleStop = async () => {
        if (abortControllerRef.current) {
            abortControllerRef.current.abort();
        }
        if (conversationId) {
            try {
                const headers = { 'x-guest-session-id': getOrCreateGuestId() };
                const jwtToken = localStorage.getItem('token');
                if (jwtToken) headers.Authorization = `Bearer ${jwtToken}`;
                await fetch(
                    `${getBackendUrl()}/api/owllee/conversations/${conversationId}/stop`,
                    { method: 'POST', headers }
                );
            } catch {
                // ignore stop error
            }
        }
        setIsStreaming(false);
    };

    const sendMessage = async (textOverride) => {
        const text = (textOverride !== undefined ? textOverride : input).trim();
        if (!text || isStreaming) return;

        setShowHistory(false);
        setInput('');
        const assistantId = `ai_${Date.now()}`;
        setMessages((prev) => [
            ...prev,
            { id: `u_${Date.now()}`, role: 'user', content: text },
            { id: assistantId, role: 'assistant', content: '' }
        ]);
        setIsStreaming(true);

        const controller = new AbortController();
        abortControllerRef.current = controller;

        try {
            const headers = {
                'Content-Type': 'application/json',
                'x-guest-session-id': getOrCreateGuestId()
            };
            const jwtToken = localStorage.getItem('token');
            if (jwtToken) {
                headers.Authorization = `Bearer ${jwtToken}`;
            }

            const response = await fetch(`${getBackendUrl()}/api/owllee/chat`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    content: text,
                    conversation_id: conversationId || undefined,
                    stream: true
                }),
                signal: controller.signal
            });

            if (!response.ok) {
                const errJson = await response.json().catch(() => ({}));
                throw new Error(errJson.errMessage || 'Không thể kết nối đến Trợ lý AI.');
            }

            const headerConvId = response.headers.get('X-Conversation-Id');
            if (headerConvId) {
                loadedConvRef.current = headerConvId;
                setConversationId(headerConvId);
                localStorage.setItem(STORAGE_CONV_KEY, headerConvId);
            }

            const contentType = response.headers.get('content-type') || '';
            if (contentType.includes('application/json')) {
                const json = await response.json();
                const finalText = json?.data?.content || json?.errMessage || 'Không có phản hồi.';
                if (json?.data?.conversation_id) {
                    loadedConvRef.current = json.data.conversation_id;
                    setConversationId(json.data.conversation_id);
                    localStorage.setItem(STORAGE_CONV_KEY, json.data.conversation_id);
                }
                setMessages((prev) =>
                    prev.map((m) => (m.id === assistantId ? { ...m, content: finalText } : m))
                );
                return;
            }

            // Đọc SSE stream từng chữ từ NodeJS Proxy
            const reader = response.body.getReader();
            const decoder = new TextDecoder('utf-8');
            let buffer = '';
            let currentEvent = 'message';
            let accumulated = '';

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });

                const lines = buffer.split(/\r?\n/);
                buffer = lines.pop() || '';

                for (const rawLine of lines) {
                    const line = rawLine.trim();
                    if (!line) {
                        currentEvent = 'message';
                        continue;
                    }
                    if (line.startsWith('event:')) {
                        currentEvent = line.slice(6).trim();
                        continue;
                    }
                    if (line.startsWith('data:')) {
                        const dataStr = line.slice(5).trim();
                        if (!dataStr || dataStr === '[DONE]') continue;

                        if (currentEvent === 'message') {
                            const { text: piece, isCumulative } = parseSsePayload(dataStr);
                            if (piece) {
                                if (isCumulative || (accumulated && piece.startsWith(accumulated))) {
                                    accumulated = piece;
                                } else {
                                    accumulated += piece;
                                }
                                const snap = accumulated;
                                setMessages((prev) =>
                                    prev.map((m) =>
                                        m.id === assistantId ? { ...m, content: snap } : m
                                    )
                                );
                            }
                        } else if (currentEvent === 'end') {
                            try {
                                const parsed = JSON.parse(dataStr);
                                if (parsed.conversation_id) {
                                    setConversationId(parsed.conversation_id);
                                    localStorage.setItem(STORAGE_CONV_KEY, parsed.conversation_id);
                                }
                                if (typeof parsed.content === 'string' && parsed.content.length >= accumulated.length) {
                                    accumulated = parsed.content;
                                    const snap = accumulated;
                                    setMessages((prev) =>
                                        prev.map((m) =>
                                            m.id === assistantId ? { ...m, content: snap } : m
                                        )
                                    );
                                }
                            } catch {
                                // ignore non-JSON end payload
                            }
                        } else if (currentEvent === 'error') {
                            const { text: errMsg } = parseSsePayload(dataStr);
                            accumulated = accumulated || errMsg || 'Đã xảy ra lỗi khi trả lời.';
                            setMessages((prev) =>
                                prev.map((m) =>
                                    m.id === assistantId ? { ...m, content: accumulated } : m
                                )
                            );
                        }
                    }
                }
            }
        } catch (error) {
            if (error.name !== 'AbortError') {
                setMessages((prev) =>
                    prev.map((m) =>
                        m.id === assistantId
                            ? {
                                  ...m,
                                  content:
                                      m.content ||
                                      error.message ||
                                      'Xin lỗi, kết nối đến Trợ lý AI bị gián đoạn.'
                              }
                            : m
                    )
                );
            }
        } finally {
            setIsStreaming(false);
            abortControllerRef.current = null;
        }
    };

    const handleKeyDown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendMessage();
        }
    };

    return (
        <div className="owllee-chat-widget">
            {isOpen && (
                <div
                    className={`owllee-chat-panel ${isExpanded ? 'is-expanded' : ''}`}
                    role="dialog"
                    aria-label="BookingCare AI Assistant"
                >
                    <div className="owllee-chat-header">
                        <div className="owllee-chat-title">
                            <span className="owllee-status-dot" />
                            <span>{agentInfo.name}</span>
                        </div>
                        <div className="owllee-chat-actions">
                            <button
                                type="button"
                                className={`owllee-icon-btn ${showHistory ? 'is-active' : ''}`}
                                onClick={handleToggleHistory}
                                title="Lịch sử trò chuyện"
                                aria-label="Lịch sử trò chuyện"
                            >
                                <i className="fas fa-history" />
                            </button>
                            <button
                                type="button"
                                className="owllee-icon-btn"
                                onClick={handleNewChat}
                                title="Cuộc trò chuyện mới"
                                aria-label="Cuộc trò chuyện mới"
                            >
                                <i className="fas fa-plus" />
                            </button>
                            <button
                                type="button"
                                className="owllee-icon-btn"
                                onClick={() => setIsExpanded((prev) => !prev)}
                                title={isExpanded ? 'Thu gọn' : 'Mở rộng'}
                                aria-label={isExpanded ? 'Thu gọn' : 'Mở rộng'}
                            >
                                <i
                                    className={`fas ${
                                        isExpanded ? 'fa-compress-alt' : 'fa-expand-alt'
                                    }`}
                                />
                            </button>
                            <button
                                type="button"
                                className="owllee-icon-btn"
                                onClick={() => setIsOpen(false)}
                                title="Đóng"
                                aria-label="Đóng"
                            >
                                <i className="fas fa-times" />
                            </button>
                        </div>
                    </div>

                    {showHistory ? (
                        <div className="owllee-history-panel">
                            <div className="owllee-history-header">
                                <span>Cuộc trò chuyện gần đây</span>
                                <button
                                    type="button"
                                    className="owllee-history-new-btn"
                                    onClick={handleNewChat}
                                >
                                    <i className="fas fa-plus" /> Đoạn chat mới
                                </button>
                            </div>
                            <div className="owllee-history-list">
                                {isLoadingConversations ? (
                                    <div className="owllee-history-empty">Đang tải lịch sử...</div>
                                ) : conversations.length === 0 ? (
                                    <div className="owllee-history-empty">
                                        Chưa có cuộc trò chuyện nào được lưu.
                                    </div>
                                ) : (
                                    conversations.map((conv) => (
                                        <div
                                            key={conv.id}
                                            className={`owllee-history-item ${
                                                conv.id === conversationId ? 'is-selected' : ''
                                            }`}
                                            onClick={() => handleSelectConversation(conv)}
                                        >
                                            <div className="owllee-history-info">
                                                <div className="owllee-history-name">
                                                    {conv.name || 'Cuộc trò chuyện mới'}
                                                </div>
                                                {conv.updated_at && (
                                                    <div className="owllee-history-time">
                                                        {new Date(conv.updated_at).toLocaleString('vi-VN')}
                                                    </div>
                                                )}
                                            </div>
                                            <div className="owllee-history-item-actions">
                                                <button
                                                    type="button"
                                                    title="Đổi tên"
                                                    onClick={(e) => handleRenameConversation(e, conv)}
                                                >
                                                    <i className="fas fa-pen" />
                                                </button>
                                                <button
                                                    type="button"
                                                    title="Xóa"
                                                    className="is-danger"
                                                    onClick={(e) => handleDeleteConversation(e, conv)}
                                                >
                                                    <i className="fas fa-trash" />
                                                </button>
                                            </div>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    ) : (
                        <div className="owllee-chat-messages">
                            {isLoadingHistory && messages.length === 0 && (
                                <div className="owllee-history-empty">Đang tải lại cuộc trò chuyện...</div>
                            )}
                            {!isLoadingHistory && messages.length === 0 && (
                            <div className="owllee-welcome">
                                <div className="owllee-msg is-assistant">
                                    <div
                                        className="owllee-msg-bubble"
                                        dangerouslySetInnerHTML={{
                                            __html: mdParser.render(agentInfo.greeting)
                                        }}
                                    />
                                </div>
                                {agentInfo.suggested_questions?.length > 0 && (
                                    <div className="owllee-suggestions">
                                        {agentInfo.suggested_questions.map((q, idx) => (
                                            <button
                                                key={idx}
                                                type="button"
                                                className="owllee-suggestion-chip"
                                                onClick={() => sendMessage(q)}
                                            >
                                                {q}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                            {messages.map((msg, idx) => {
                                const isLastAssistant =
                                    msg.role !== 'user' &&
                                    idx === messages.length - 1 &&
                                    !isStreaming;
                                const { cleanText, suggestions } =
                                    msg.role === 'user'
                                        ? { cleanText: msg.content, suggestions: [] }
                                        : splitSuggestions(msg.content);

                                return (
                                    <React.Fragment key={msg.id}>
                                        <div
                                            className={`owllee-msg ${
                                                msg.role === 'user' ? 'is-user' : 'is-assistant'
                                            }`}
                                        >
                                            <div className="owllee-msg-bubble">
                                                {msg.role === 'user' ? (
                                                    cleanText
                                                ) : cleanText ? (
                                                    <div
                                                        className="owllee-markdown"
                                                        dangerouslySetInnerHTML={{
                                                            __html: mdParser.render(cleanText)
                                                        }}
                                                    />
                                                ) : (
                                                    <span className="owllee-typing">
                                                        Đang suy nghĩ...
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        {isLastAssistant && suggestions.length > 0 && (
                                            <div className="owllee-suggestions owllee-followup-suggestions">
                                                {suggestions.map((q, sIdx) => (
                                                    <button
                                                        key={sIdx}
                                                        type="button"
                                                        className="owllee-suggestion-chip"
                                                        onClick={() => sendMessage(q)}
                                                    >
                                                        {q}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </React.Fragment>
                                );
                            })}
                            <div ref={messagesEndRef} />
                        </div>
                    )}

                    <div className="owllee-chat-input-bar">
                        <textarea
                            rows={1}
                            value={input}
                            onChange={(e) => setInput(e.target.value)}
                            onKeyDown={handleKeyDown}
                            placeholder="Hỏi về bác sĩ, chuyên khoa, lịch trống..."
                            disabled={isStreaming}
                        />
                        {isStreaming ? (
                            <button
                                type="button"
                                className="owllee-send-btn is-stop"
                                onClick={handleStop}
                                title="Dừng trả lời"
                            >
                                <i className="fas fa-stop" />
                            </button>
                        ) : (
                            <button
                                type="button"
                                className="owllee-send-btn"
                                onClick={() => sendMessage()}
                                disabled={!input.trim()}
                                title="Gửi"
                            >
                                <i className="fas fa-paper-plane" />
                            </button>
                        )}
                    </div>
                </div>
            )}

            <button
                type="button"
                className={`owllee-chat-bubble ${isOpen ? 'is-open' : ''}`}
                onClick={() => setIsOpen((prev) => !prev)}
                title="Trò chuyện với Trợ lý AI BookingCare"
                aria-label="Mở Trợ lý AI BookingCare"
            >
                <i className={`fas ${isOpen ? 'fa-times' : 'fa-comment-medical'}`} />
            </button>
        </div>
    );
};

export default OwlleeChatWidget;
