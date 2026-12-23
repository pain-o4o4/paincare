import botService from '../services/botService';

let handleGetBotDoctors = async (req, res) => {
    try {
        let response = await botService.getBotDoctorsService(req.query);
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

let handleGetBotDoctorDetail = async (req, res) => {
    try {
        let id = req.params.id || req.query.id;
        let response = await botService.getBotDoctorDetailService(id);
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

let handleGetBotAvailableDoctors = async (req, res) => {
    try {
        let response = await botService.getBotAvailableDoctorsService(req.query);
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

let handleGetBotDoctorSlots = async (req, res) => {
    try {
        let id = req.params.id || req.query.id;
        let response = await botService.getBotDoctorSlotsService(id, req.query.date);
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

let handleGetBotClinics = async (req, res) => {
    try {
        let response = await botService.getBotClinicsService(req.query);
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

let handleGetBotDoctorsByClinic = async (req, res) => {
    try {
        let id = req.params.id || req.query.id;
        let response = await botService.getBotDoctorsByClinicService(id, req.query);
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

let handleGetBotSpecialties = async (req, res) => {
    try {
        let response = await botService.getBotSpecialtiesService(req.query);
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

let handleGetBotDoctorsBySpecialty = async (req, res) => {
    try {
        let id = req.params.id || req.query.id;
        let response = await botService.getBotDoctorsBySpecialtyService(id, req.query);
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

let handleGetBotSessionUser = async (req, res) => {
    try {
        let conversationId = req.query.conversationId || req.query.conversation_id;
        let response = await botService.getBotSessionUserService(conversationId, req.botTurnUser || null);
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

let handleGetBotPatientBookings = async (req, res) => {
    try {
        let id = req.params.id || req.query.id || req.query.patientId;
        let response = await botService.getBotPatientBookingsService(id, req.query.status, {
            email: req.query.email,
            conversationId: req.query.conversationId || req.query.conversation_id,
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
    handleGetBotDoctors,
    handleGetBotDoctorDetail,
    handleGetBotAvailableDoctors,
    handleGetBotDoctorSlots,
    handleGetBotClinics,
    handleGetBotDoctorsByClinic,
    handleGetBotSpecialties,
    handleGetBotDoctorsBySpecialty,
    handleGetBotStatsOverview,
    handleExchangeBotTurnCode,
    handleGetBotSessionUser,
    handleGetBotPatientBookings,
    handleCreateBotBooking
};
