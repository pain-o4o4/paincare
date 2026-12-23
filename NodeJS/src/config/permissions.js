// src/config/permissions.js

export const ROLES = {
    ADMIN: 'R1',
    DOCTOR: 'R2',
    PATIENT: 'R3'
};

// ==========================================
// DANH SÁCH API CÔNG KHAI (KHÔNG YÊU CẦU ĐĂNG NHẬP)
// ==========================================
export const PUBLIC_PATHS = [
    // Auth & Utilities
    '/api/login',
    '/api/register',
    '/api/refresh-token',
    '/api/logout',
    '/api/forgot-password',
    '/api/reset-password',
    '/api/allcode',
    '/api/search',
    '/api/save-search-history',
    '/api/get-search-history',
    '/api/delete-search-history-item',
    '/api/clear-search-history',

    // Xem thông tin (Trang chủ & Chi tiết)
    '/api/top-doctor-home',
    '/api/get-all-doctors',
    '/api/get-detail-doctor-by-id',
    '/api/get-schedule-doctor-by-date',
    '/api/get-extra-infor-doctor-by-id',
    '/api/get-profile-doctor-by-id',

    '/api/get-all-specialty',
    '/api/get-detail-specialty-by-id',

    '/api/get-all-clinic',
    '/api/get-detail-clinic-by-id',

    '/api/get-handbook',
    '/api/get-detail-handbook-by-id',

    // Luồng tương tác của khách vãng lai / webhook
    '/api/verify-book-appointment',
    '/api/payos-webhook',
    '/api/verify-payment-status',
    '/api/chat-with-ai',
    '/api/get-chat-sessions',
    '/api/get-chat-history',
    '/api/save-chat-message',
    '/api/get-system-statistics',
    '/api/sync-rag'
];

// Prefix công khai cho Owllee Chat Proxy (hỗ trợ cả khách vãng lai lẫn user đã login)
export const PUBLIC_PREFIXES = ['/api/owllee/'];

// ==========================================
// PREFIX API CHO PHÉP BOT OWLLEE GỌI BẰNG x-bookingcare-key
// (Nguyên tắc quyền tối thiểu — chỉ mở /api/bot/*, KHÔNG mở API web/Admin)
// ==========================================
export const BOT_ALLOWED_PREFIXES = ['/api/bot/'];

// ==========================================
// DANH SÁCH PHÂN QUYỀN (CHỈ DÀNH CHO NHỮNG ROLE NÀY)
// ==========================================
export const PERMISSIONS = {
    [ROLES.ADMIN]: [
        // Quản lý Users
        '/api/get-all-users',
        '/api/edit-user',
        '/api/delete-user',
        '/api/create-new-user',
        '/api/update-patient',

        // Quản lý Bác sĩ (Admin có thể hỗ trợ)
        '/api/save-infor-doctor',
        '/api/bulk-create-schedule',

        // Quản lý Chuyên khoa
        '/api/create-new-specialty',
        '/api/delete-specialty',
        '/api/edit-specialty',

        // Quản lý Phòng khám
        '/api/create-new-clinic',
        '/api/delete-clinic',
        '/api/edit-clinic',

        // Quản lý Cẩm nang
        '/api/create-new-handbook',
        '/api/delete-handbook',
        '/api/edit-handbook',
        '/api/chat-with-ai',
        '/api/send-message',
        '/api/get-messages',
        '/api/get-chat-history-sidebar',
        '/api/search-users-for-chat',
        '/api/delete-conversation',
        '/api/mark-messages-as-read',
        '/api/get-quick-replies',
        '/api/save-quick-reply',
        '/api/delete-quick-reply',
        '/api/get-all-global-quick-replies',
        '/api/save-global-quick-reply',
        '/api/update-reaction',
        '/api/get-list-booking-history',
        '/api/update-booking',
        '/api/update-booking-status',
        '/api/delete-booking'
    ],

    [ROLES.DOCTOR]: [
        '/api/get-all-users',
        '/api/save-infor-doctor',
        '/api/bulk-create-schedule',
        '/api/get-list-patient-for-doctor',
        '/api/update-booking-status',
        '/api/chat-with-ai',
        '/api/send-message',
        '/api/get-messages',
        '/api/get-chat-history-sidebar',
        '/api/search-users-for-chat',
        '/api/delete-conversation',
        '/api/mark-messages-as-read',
        '/api/get-quick-replies',
        '/api/save-quick-reply',
        '/api/delete-quick-reply',
        '/api/get-all-global-quick-replies',
        '/api/update-reaction',
        '/api/get-list-booking-history',
        '/api/update-booking',
        '/api/delete-booking'
    ],

    [ROLES.PATIENT]: [
        '/api/patient-book-appointment',
        '/api/get-all-appointments-by-id',
        '/api/get-history-appointment-by-id',
        '/api/get-detail-schedule-patient',
        '/api/update-patient',
        '/api/chat-with-ai',
        '/api/send-message',
        '/api/get-messages',
        '/api/get-chat-history-sidebar',
        '/api/search-users-for-chat',
        '/api/delete-conversation',
        '/api/mark-messages-as-read',
        '/api/update-reaction'
    ]
};