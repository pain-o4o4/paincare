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

    const messagesEndRef = useRef(null);
    const abortControllerRef = useRef(null);
    const lastClaimedKeyRef = useRef('');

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
        setMessages([]);
        setConversationId('');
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
                setConversationId(headerConvId);
                localStorage.setItem(STORAGE_CONV_KEY, headerConvId);
            }

            const contentType = response.headers.get('content-type') || '';
            if (contentType.includes('application/json')) {
                const json = await response.json();
                const finalText = json?.data?.content || json?.errMessage || 'Không có phản hồi.';
                if (json?.data?.conversation_id) {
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

                    <div className="owllee-chat-messages">
                        {messages.length === 0 && (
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

                        {messages.map((msg) => (
                            <div
                                key={msg.id}
                                className={`owllee-msg ${
                                    msg.role === 'user' ? 'is-user' : 'is-assistant'
                                }`}
                            >
                                <div className="owllee-msg-bubble">
                                    {msg.role === 'user' ? (
                                        msg.content
                                    ) : msg.content ? (
                                        <div
                                            className="owllee-markdown"
                                            dangerouslySetInnerHTML={{
                                                __html: mdParser.render(msg.content)
                                            }}
                                        />
                                    ) : (
                                        <span className="owllee-typing">
                                            Đang suy nghĩ...
                                        </span>
                                    )}
                                </div>
                            </div>
                        ))}
                        <div ref={messagesEndRef} />
                    </div>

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
