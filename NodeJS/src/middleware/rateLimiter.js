const rateLimit = require('express-rate-limit');

const searchRateLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minutes
    max: 60, // Limit each IP to 60 requests per `window` (here, per 1 minute)
    message: { errCode: 429, message: 'Quá nhiều yêu cầu, vui lòng thử lại sau.' },
    standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
    legacyHeaders: false, // Disable the `X-RateLimit-*` headers
});

const botRateLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 phút
    max: 120, // Giới hạn tối đa 120 request/phút cho Bot Owllee
    message: { errCode: 429, message: 'Bot vượt quá giới hạn request/phút, vui lòng thử lại sau.' },
    standardHeaders: true,
    legacyHeaders: false,
});

const applyBotRateLimiter = (req, res, next) => {
    if (
        req.headers['bookingcarekey'] ||
        req.headers['x-bookingcare-key'] ||
        req.headers['x_bookingcare_key']
    ) {
        return botRateLimiter(req, res, next);
    }
    return next();
};

export { searchRateLimiter, botRateLimiter, applyBotRateLimiter };
