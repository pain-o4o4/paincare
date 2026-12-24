import botService from '../services/botService';

// Health-check nhanh qua GET (tiện test ngrok / BOT_API_KEY bằng curl)
let handleGetBotStatsOverview = async (req, res) => {
    try {
        let response = await botService.getBotStatsOverviewService(req.query);
        return res.status(200).json(response);
    } catch (error) {
        console.log(error);
        return res.status(200).json({
            errCode: -1,
            errMessage: 'Error from server',
            errPin: JSON.stringify(error)
        });
    }
};

// 1. Endpoint tổng hợp cho Workflow 1 (9/9 chức năng tra cứu qua payload_json)
let handleBotLookup = async (req, res) => {
    try {
        let payload = req.body || {};
        if (typeof payload.payload_json === 'string') {
            try {
                payload = JSON.parse(payload.payload_json);
            } catch (parseErr) {
                return res.status(200).json({ errCode: 1, errMessage: 'payload_json không hợp lệ' });
            }
        }
        const action = String(payload.action || 'search_doctors').trim().toLowerCase();
        let response;

        if (action === 'doctor_slots') {
            response = await botService.getBotDoctorSlotsService(payload.doctor_id || payload.doctorId, payload.date);
        } else if (action === 'doctor_detail') {
            response = await botService.getBotDoctorDetailService(payload.doctor_id || payload.doctorId);
        } else if (action === 'available_doctors') {
            response = await botService.getBotAvailableDoctorsService({
                date: payload.date || 'hôm nay',
                session: payload.session,
                province: payload.province,
                specialty: payload.specialty,
                maxPrice: payload.max_price || payload.maxPrice,
                limit: payload.limit || 8
            });
        } else if (action === 'search_clinics') {
            response = await botService.getBotClinicsService({
                q: payload.q || payload.clinic,
                province: payload.province,
                limit: payload.limit || 8
            });
        } else if (action === 'clinic_doctors' && (payload.clinic_id || payload.clinicId)) {
            response = await botService.getBotDoctorsByClinicService(payload.clinic_id || payload.clinicId, {
                specialty: payload.specialty,
                maxPrice: payload.max_price || payload.maxPrice,
                limit: payload.limit || 8
            });
        } else if (action === 'list_specialties') {
            response = await botService.getBotSpecialtiesService({
                q: payload.q || payload.specialty,
                limit: payload.limit || 30
            });
        } else if (action === 'specialty_doctors' && (payload.specialty_id || payload.specialtyId)) {
            response = await botService.getBotDoctorsBySpecialtyService(payload.specialty_id || payload.specialtyId, {
                province: payload.province,
                maxPrice: payload.max_price || payload.maxPrice,
                limit: payload.limit || 8
            });
        } else if (action === 'stats_overview') {
            response = await botService.getBotStatsOverviewService({
                province: payload.province,
                specialty: payload.specialty
            });
        } else {
            response = await botService.getBotDoctorsService({
                q: payload.q,
                province: payload.province,
                specialty: payload.specialty,
                clinic: payload.clinic,
                maxPrice: payload.max_price || payload.maxPrice,
                limit: payload.limit || 8
            });
        }

        return res.status(200).json(response);
    } catch (error) {
        console.log(error);
        return res.status(200).json({
            errCode: -1,
            errMessage: 'Error from server',
            errPin: JSON.stringify(error)
        });
    }
};

// 2. Đổi mã AES-256-GCM turn_code 1 lần dùng -> short_lived_token sống 60s (Workflow 2 & 3)
let handleExchangeBotTurnCode = async (req, res) => {
    try {
        const turnCode = req.body?.turn_code || req.body?.turnCode || '';
        let response = await botService.exchangeBotTurnCodeService(turnCode);
        const httpStatus = response && response.ok ? 200 : 401;
        return res.status(httpStatus).json(response);
    } catch (error) {
        console.log(error);
        return res.status(500).json({
            errCode: -1,
            ok: false,
            failure_reason: 'Error from server'
        });
    }
};

// 3. Tra cứu lịch hẹn sắp tới & lịch sử khám của bệnh nhân (Workflow 3)
let handleGetBotPatientBookings = async (req, res) => {
    try {
        let body = req.body || {};
        if (typeof body.payload_json === 'string') {
            try {
                body = JSON.parse(body.payload_json);
            } catch (parseErr) {
                return res.status(200).json({ errCode: 1, errMessage: 'payload_json không hợp lệ' });
            }
        }
        let id = req.params.id || req.query.id || req.query.patientId || body.patientId || body.patient_id;
        let status = req.query.status || body.status || 'all';
        let response = await botService.getBotPatientBookingsService(id, status, {
            email: req.query.email || body.email,
            conversationId: req.query.conversationId || req.query.conversation_id || body.conversationId || body.conversation_id,
            botTurnUser: req.botTurnUser || null
        });
        return res.status(200).json(response);
    } catch (error) {
        console.log(error);
        return res.status(200).json({
            errCode: -1,
            errMessage: 'Error from server',
            errPin: JSON.stringify(error)
        });
    }
};

// 4. Tạo lịch đặt khám mới + link thanh toán PayOS (Workflow 2 — cả Đã login & Khách vãng lai)
let handleCreateBotBooking = async (req, res) => {
    try {
        let infor = req.body || {};
        if (typeof infor.payload_json === 'string') {
            try {
                infor = JSON.parse(infor.payload_json);
            } catch (parseErr) {
                return res.status(200).json({ errCode: 1, errMessage: 'payload_json không hợp lệ' });
            }
        }
        let response = await botService.createBotBookingService(infor, {
            botTurnUser: req.botTurnUser || null
        });
        return res.status(200).json(response);
    } catch (error) {
        console.log(error);
        return res.status(200).json({
            errCode: -1,
            errMessage: 'Error from server',
            errPin: JSON.stringify(error)
        });
    }
};

module.exports = {
    handleGetBotStatsOverview,
    handleBotLookup,
    handleExchangeBotTurnCode,
    handleGetBotPatientBookings,
    handleCreateBotBooking
};
