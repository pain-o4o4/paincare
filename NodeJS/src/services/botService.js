import crypto from 'crypto';
import db from '../../models/index';
import patientService from './patientService';
import JWTAction from '../middleware/JWTAction';
import moment from 'moment';
import { Op } from 'sequelize';

const TIME_ORDER = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10'];
const MORNING_SLOTS = ['T1', 'T2', 'T3', 'T4', 'T5'];
const AFTERNOON_SLOTS = ['T6', 'T7', 'T8', 'T9', 'T10'];

const stripHtml = (text, maxLen = 400) => {
    if (!text) return '';
    const cleaned = String(text).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned.length > maxLen) return cleaned.slice(0, maxLen).trim() + '...';
    return cleaned;
};

const clampLimit = (val, defaultVal = 10, maxVal = 50) => {
    const n = parseInt(val, 10);
    if (Number.isNaN(n) || n < 1) return defaultVal;
    return Math.min(n, maxVal);
};

// Chuẩn hóa ngày: hỗ trợ 'hôm nay', 'ngày mai', 'DD/MM/YYYY', 'YYYY-MM-DD', hoặc timestamp ms
const normalizeDateVN = (rawDate, defaultToday = false) => {
    const nowVN = moment().utcOffset(7);
    if (!rawDate || !String(rawDate).trim()) {
        return defaultToday ? nowVN.format('DD/MM/YYYY') : null;
    }
    const s = String(rawDate).trim().toLowerCase();
    if (['hôm nay', 'hom nay', 'today'].includes(s)) {
        return nowVN.format('DD/MM/YYYY');
    }
    if (['ngày mai', 'ngay mai', 'mai', 'tomorrow'].includes(s)) {
        return nowVN.clone().add(1, 'day').format('DD/MM/YYYY');
    }
    if (/^\d{10,13}$/.test(s)) {
        const ms = s.length === 10 ? Number(s) * 1000 : Number(s);
        return moment(ms).utcOffset(7).format('DD/MM/YYYY');
    }
    if (moment(rawDate, 'DD/MM/YYYY', true).isValid()) {
        return String(rawDate).trim();
    }
    if (moment(rawDate, 'YYYY-MM-DD', true).isValid()) {
        return moment(rawDate, 'YYYY-MM-DD', true).format('DD/MM/YYYY');
    }
    return null;
};

// Include chuẩn cho thông tin bác sĩ (tái sử dụng nhiều hàm)
const buildDoctorIncludes = ({ specialty, clinic, province, position, includeMarkdown = false } = {}) => {
    const doctorInforInclude = [
        {
            model: db.Specialty,
            as: 'specialtyData',
            attributes: ['id', 'name'],
            ...(specialty ? { where: { name: { [Op.like]: `%${String(specialty).trim()}%` } }, required: true } : { required: false })
        },
        {
            model: db.Clinic,
            as: 'clinicData',
            attributes: ['id', 'name', 'address'],
            ...(clinic ? { where: { name: { [Op.like]: `%${String(clinic).trim()}%` } }, required: true } : { required: false })
        },
        {
            model: db.Allcode,
            as: 'priceTypeData',
            attributes: ['keyMap', 'valueVi'],
            required: false
        },
        {
            model: db.Allcode,
            as: 'provinceTypeData',
            attributes: ['keyMap', 'valueVi'],
            ...(province ? { where: { valueVi: { [Op.like]: `%${String(province).trim()}%` } }, required: true } : { required: false })
        },
        {
            model: db.Allcode,
            as: 'paymentTypeData',
            attributes: ['keyMap', 'valueVi'],
            required: false
        }
    ];

    const includes = [
        {
            model: db.Allcode,
            as: 'positionData',
            attributes: ['keyMap', 'valueVi'],
            ...(position ? { where: { valueVi: { [Op.like]: `%${String(position).trim()}%` } }, required: true } : { required: false })
        },
        {
            model: db.Allcode,
            as: 'genderData',
            attributes: ['keyMap', 'valueVi'],
            required: false
        },
        {
            model: db.Doctor_infor,
            as: 'doctorinforData',
            attributes: ['doctorId', 'specialtyId', 'clinicId', 'priceId', 'provinceId', 'paymentId', 'note', 'count'],
            required: true,
            include: doctorInforInclude
        }
    ];

    if (includeMarkdown) {
        includes.push({
            model: db.Markdown,
            as: 'markdownData',
            attributes: ['description', 'contentMarkdown'],
            required: false
        });
    }

    return includes;
};

const formatDoctorRecord = (user, includeExtra = false) => {
    const info = user.doctorinforData || {};
    const priceNum = info.priceTypeData?.valueVi ? Number(info.priceTypeData.valueVi) : null;
    const base = {
        doctorId: user.id,
        fullName: `${user.lastName || ''} ${user.firstName || ''}`.trim(),
        position: user.positionData?.valueVi || 'Bác sĩ',
        gender: user.genderData?.valueVi || 'Chưa cập nhật',
        specialtyId: info.specialtyData?.id || info.specialtyId || null,
        specialtyName: info.specialtyData?.name || null,
        clinicId: info.clinicData?.id || info.clinicId || null,
        clinicName: info.clinicData?.name || null,
        clinicAddress: info.clinicData?.address || null,
        province: info.provinceTypeData?.valueVi || null,
        priceVnd: Number.isNaN(priceNum) ? null : priceNum,
        paymentMethod: info.paymentTypeData?.valueVi || null,
        bookingCount: Number(info.count || 0),
        note: info.note || ''
    };

    if (includeExtra) {
        base.email = user.email || null;
        base.phoneNumber = user.phonenumber || null;
        base.intro = user.markdownData?.description || null;
        base.bioSummary = stripHtml(user.markdownData?.contentMarkdown, 600);
    }

    return base;
};

// 1. Lọc danh sách bác sĩ đa điều kiện + tổng số khớp
let getBotDoctorsService = (query = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const { keyword, specialty, clinic, province, position, minPrice, maxPrice, sort = 'popular', limit } = query;
            const safeLimit = clampLimit(limit, 10, 30);

            const users = await db.User.findAll({
                where: { roleId: 'R2' },
                attributes: ['id', 'firstName', 'lastName', 'positionId', 'gender'],
                include: buildDoctorIncludes({ specialty, clinic, province, position }),
                raw: false,
                nest: true
            });

            let list = users.map((u) => formatDoctorRecord(u));

            if (keyword && String(keyword).trim()) {
                const kw = String(keyword).trim().toLowerCase();
                list = list.filter((d) =>
                    (d.fullName || '').toLowerCase().includes(kw) ||
                    (d.specialtyName || '').toLowerCase().includes(kw) ||
                    (d.clinicName || '').toLowerCase().includes(kw)
                );
            }
            if (minPrice !== undefined && String(minPrice).trim() !== '' && !Number.isNaN(Number(minPrice))) {
                list = list.filter((d) => d.priceVnd !== null && d.priceVnd >= Number(minPrice));
            }
            if (maxPrice !== undefined && String(maxPrice).trim() !== '' && !Number.isNaN(Number(maxPrice))) {
                list = list.filter((d) => d.priceVnd !== null && d.priceVnd <= Number(maxPrice));
            }

            if (sort === 'price_asc') {
                list.sort((a, b) => (a.priceVnd ?? Infinity) - (b.priceVnd ?? Infinity) || a.doctorId - b.doctorId);
            } else if (sort === 'price_desc') {
                list.sort((a, b) => (b.priceVnd ?? -1) - (a.priceVnd ?? -1) || a.doctorId - b.doctorId);
            } else {
                list.sort((a, b) => b.bookingCount - a.bookingCount || a.doctorId - b.doctorId);
            }

            const total = list.length;
            const sliced = list.slice(0, safeLimit);

            resolve({ errCode: 0, total, returned: sliced.length, data: sliced });
        } catch (e) {
            reject(e);
        }
    });
};

// 2. Chi tiết 1 bác sĩ
let getBotDoctorDetailService = (doctorId) => {
    return new Promise(async (resolve, reject) => {
        try {
            const id = parseInt(doctorId, 10);
            if (Number.isNaN(id)) {
                return resolve({ errCode: 1, errMessage: 'doctorId không hợp lệ' });
            }

            const user = await db.User.findOne({
                where: { id, roleId: 'R2' },
                attributes: ['id', 'email', 'phonenumber', 'firstName', 'lastName', 'positionId', 'gender'],
                include: buildDoctorIncludes({ includeMarkdown: true }),
                raw: false,
                nest: true
            });

            if (!user) {
                return resolve({ errCode: 2, errMessage: `Không tìm thấy bác sĩ id=${id}` });
            }

            resolve({ errCode: 0, data: formatDoctorRecord(user, true) });
        } catch (e) {
            reject(e);
        }
    });
};

// 3. Tìm bác sĩ CÓ LỊCH TRỐNG theo ngày + chuyên khoa + tỉnh thành + buổi sáng/chiều
let getBotAvailableDoctorsService = (query = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const { date, specialty, province, clinic, session, maxPrice, limit } = query;
            const targetDate = normalizeDateVN(date, true);
            if (!targetDate) {
                return resolve({ errCode: 1, errMessage: 'Định dạng ngày không hợp lệ (hỗ trợ DD/MM/YYYY, hôm nay, ngày mai).' });
            }

            const safeLimit = clampLimit(limit, 8, 20);

            // Bước 1: Lọc bác sĩ theo tiêu chí bằng Sequelize ORM
            const users = await db.User.findAll({
                where: { roleId: 'R2' },
                attributes: ['id', 'firstName', 'lastName', 'positionId', 'gender'],
                include: buildDoctorIncludes({ specialty, clinic, province }),
                raw: false,
                nest: true
            });

            let doctors = users.map((u) => formatDoctorRecord(u));
            if (maxPrice !== undefined && String(maxPrice).trim() !== '' && !Number.isNaN(Number(maxPrice))) {
                doctors = doctors.filter((d) => d.priceVnd !== null && d.priceVnd <= Number(maxPrice));
            }
            doctors.sort((a, b) => b.bookingCount - a.bookingCount || a.doctorId - b.doctorId);

            if (!doctors.length) {
                return resolve({ errCode: 0, date: targetDate, session: session || 'all', total: 0, data: [] });
            }

            const doctorIds = doctors.map((d) => d.doctorId);
            const scheduleWhere = {
                date: targetDate,
                doctorId: { [Op.in]: doctorIds }
            };
            if (session === 'morning') scheduleWhere.timeType = { [Op.in]: MORNING_SLOTS };
            else if (session === 'afternoon') scheduleWhere.timeType = { [Op.in]: AFTERNOON_SLOTS };

            // Bước 2: Lấy lịch khám & số lượt đã đặt song song bằng Sequelize ORM
            const [schedules, activeBookings] = await Promise.all([
                db.Schedule.findAll({
                    where: scheduleWhere,
                    attributes: ['doctorId', 'timeType', 'maxNumber'],
                    include: [
                        { model: db.Allcode, as: 'timeTypeData', attributes: ['valueVi'], required: false }
                    ],
                    raw: false,
                    nest: true
                }),
                db.Booking.findAll({
                    where: {
                        date: targetDate,
                        doctorId: { [Op.in]: doctorIds },
                        statusId: { [Op.in]: ['S1', 'S2', 'S3'] }
                    },
                    attributes: ['doctorId', 'timeType'],
                    raw: true
                })
            ]);

            const bookedMap = {};
            for (const b of activeBookings) {
                const key = `${b.doctorId}_${b.timeType}`;
                bookedMap[key] = (bookedMap[key] || 0) + 1;
            }

            const slotsByDoctor = {};
            for (const sc of schedules) {
                const max = Number(sc.maxNumber || 10);
                const booked = bookedMap[`${sc.doctorId}_${sc.timeType}`] || 0;
                const remaining = Math.max(0, max - booked);
                if (remaining <= 0) continue;

                if (!slotsByDoctor[sc.doctorId]) slotsByDoctor[sc.doctorId] = [];
                slotsByDoctor[sc.doctorId].push({
                    timeType: sc.timeType,
                    timeLabel: sc.timeTypeData?.valueVi || sc.timeType,
                    remainingSlots: remaining,
                    maxNumber: max
                });
            }

            const result = [];
            for (const doc of doctors) {
                const slots = slotsByDoctor[doc.doctorId];
                if (!slots || !slots.length) continue;
                slots.sort((a, b) => TIME_ORDER.indexOf(a.timeType) - TIME_ORDER.indexOf(b.timeType));
                result.push({
                    ...doc,
                    availableSlots: slots,
                    totalRemainingSlots: slots.reduce((sum, s) => sum + s.remainingSlots, 0)
                });
                if (result.length >= safeLimit) break;
            }

            resolve({
                errCode: 0,
                date: targetDate,
                session: session || 'all',
                total: result.length,
                data: result
            });
        } catch (e) {
            reject(e);
        }
    });
};

// 4. Xem chính xác số slot còn lại của 1 bác sĩ
let getBotDoctorSlotsService = (doctorId, rawDate) => {
    return new Promise(async (resolve, reject) => {
        try {
            const id = parseInt(doctorId, 10);
            if (Number.isNaN(id)) {
                return resolve({ errCode: 1, errMessage: 'doctorId không hợp lệ' });
            }

            const targetDate = rawDate ? normalizeDateVN(rawDate, false) : null;
            if (rawDate && !targetDate) {
                return resolve({ errCode: 1, errMessage: 'Định dạng ngày không hợp lệ (dùng DD/MM/YYYY, hôm nay hoặc ngày mai).' });
            }

            const scheduleWhere = { doctorId: id };
            const bookingWhere = { doctorId: id, statusId: { [Op.in]: ['S1', 'S2', 'S3'] } };
            if (targetDate) {
                scheduleWhere.date = targetDate;
                bookingWhere.date = targetDate;
            }

            const [schedules, activeBookings] = await Promise.all([
                db.Schedule.findAll({
                    where: scheduleWhere,
                    attributes: ['id', 'date', 'timeType', 'maxNumber', 'clinicId'],
                    include: [
                        { model: db.Allcode, as: 'timeTypeData', attributes: ['valueVi'], required: false },
                        { model: db.Clinic, as: 'clinicData', attributes: ['name'], required: false }
                    ],
                    raw: false,
                    nest: true
                }),
                db.Booking.findAll({
                    where: bookingWhere,
                    attributes: ['date', 'timeType'],
                    raw: true
                })
            ]);

            const bookedMap = {};
            for (const b of activeBookings) {
                const key = `${b.date}_${b.timeType}`;
                bookedMap[key] = (bookedMap[key] || 0) + 1;
            }

            const todayStart = moment().utcOffset(7).startOf('day');
            let slots = schedules
                .filter((sc) => {
                    if (targetDate) return true;
                    const m = moment(sc.date, 'DD/MM/YYYY', true);
                    return m.isValid() && m.isSameOrAfter(todayStart);
                })
                .map((sc) => {
                    const max = Number(sc.maxNumber || 10);
                    const booked = bookedMap[`${sc.date}_${sc.timeType}`] || 0;
                    const remaining = Math.max(0, max - booked);
                    return {
                        date: sc.date,
                        timeType: sc.timeType,
                        timeLabel: sc.timeTypeData?.valueVi || sc.timeType,
                        bookedCount: booked,
                        maxNumber: max,
                        remainingSlots: remaining,
                        isFull: remaining === 0,
                        clinicName: sc.clinicData?.name || null
                    };
                });

            slots.sort((a, b) => {
                const da = moment(a.date, 'DD/MM/YYYY').valueOf();
                const dbVal = moment(b.date, 'DD/MM/YYYY').valueOf();
                if (da !== dbVal) return da - dbVal;
                return TIME_ORDER.indexOf(a.timeType) - TIME_ORDER.indexOf(b.timeType);
            });
            slots = slots.slice(0, 40);

            const availableOnly = slots.filter((s) => !s.isFull);
            resolve({
                errCode: 0,
                doctorId: id,
                date: targetDate || 'upcoming',
                totalSlotsFound: slots.length,
                availableSlotsCount: availableOnly.length,
                totalRemainingCapacity: availableOnly.reduce((sum, s) => sum + s.remainingSlots, 0),
                data: slots
            });
        } catch (e) {
            reject(e);
        }
    });
};

// 5a. Danh sách phòng khám + số lượng bác sĩ
let getBotClinicsService = (query = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const { keyword, province, specialty, limit } = query;
            const safeLimit = clampLimit(limit, 15, 50);

            const clinicWhere = {};
            if (keyword && String(keyword).trim()) {
                const like = `%${String(keyword).trim()}%`;
                clinicWhere[Op.or] = [
                    { name: { [Op.like]: like } },
                    { address: { [Op.like]: like } }
                ];
            }

            const clinics = await db.Clinic.findAll({
                where: clinicWhere,
                attributes: ['id', 'name', 'address'],
                include: [
                    {
                        model: db.Doctor_infor,
                        as: 'doctorClinic',
                        attributes: ['doctorId'],
                        required: Boolean(province || specialty),
                        include: [
                            ...(specialty ? [{ model: db.Specialty, as: 'specialtyData', attributes: ['id'], where: { name: { [Op.like]: `%${String(specialty).trim()}%` } }, required: true }] : []),
                            ...(province ? [{ model: db.Allcode, as: 'provinceTypeData', attributes: ['keyMap'], where: { valueVi: { [Op.like]: `%${String(province).trim()}%` } }, required: true }] : [])
                        ]
                    }
                ],
                raw: false,
                nest: true
            });

            const list = clinics
                .map((c) => {
                    const uniqueDocs = new Set((c.doctorClinic || []).map((d) => d.doctorId));
                    return {
                        clinicId: c.id,
                        clinicName: c.name,
                        address: c.address || '',
                        doctorCount: uniqueDocs.size
                    };
                })
                .sort((a, b) => b.doctorCount - a.doctorCount || a.clinicId - b.clinicId)
                .slice(0, safeLimit);

            resolve({ errCode: 0, total: list.length, data: list });
        } catch (e) {
            reject(e);
        }
    });
};

// 5b. Danh sách bác sĩ thuộc 1 phòng khám
let getBotDoctorsByClinicService = (clinicId, query = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const id = parseInt(clinicId, 10);
            if (Number.isNaN(id)) {
                return resolve({ errCode: 1, errMessage: 'clinicId không hợp lệ' });
            }
            const safeLimit = clampLimit(query.limit, 15, 50);

            const users = await db.User.findAll({
                where: { roleId: 'R2' },
                attributes: ['id', 'firstName', 'lastName', 'positionId', 'gender'],
                include: buildDoctorIncludes({ specialty: query.specialty }),
                raw: false,
                nest: true
            });

            const list = users
                .map((u) => formatDoctorRecord(u))
                .filter((d) => Number(d.clinicId) === id)
                .sort((a, b) => b.bookingCount - a.bookingCount || a.doctorId - b.doctorId)
                .slice(0, safeLimit);

            resolve({ errCode: 0, clinicId: id, total: list.length, data: list });
        } catch (e) {
            reject(e);
        }
    });
};

// 6a. Danh sách chuyên khoa + số lượng bác sĩ
let getBotSpecialtiesService = (query = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const { keyword, limit } = query;
            const safeLimit = clampLimit(limit, 50, 100);

            const where = {};
            if (keyword && String(keyword).trim()) {
                where.name = { [Op.like]: `%${String(keyword).trim()}%` };
            }

            const specialties = await db.Specialty.findAll({
                where,
                attributes: ['id', 'name'],
                include: [
                    {
                        model: db.Doctor_infor,
                        as: 'doctorSpecialty',
                        attributes: ['doctorId'],
                        required: false
                    }
                ],
                raw: false,
                nest: true
            });

            const list = specialties
                .map((s) => {
                    const uniqueDocs = new Set((s.doctorSpecialty || []).map((d) => d.doctorId));
                    return {
                        specialtyId: s.id,
                        specialtyName: s.name,
                        doctorCount: uniqueDocs.size
                    };
                })
                .sort((a, b) => b.doctorCount - a.doctorCount || a.specialtyId - b.specialtyId)
                .slice(0, safeLimit);

            resolve({ errCode: 0, total: list.length, data: list });
        } catch (e) {
            reject(e);
        }
    });
};

// 6b. Danh sách bác sĩ thuộc 1 chuyên khoa
let getBotDoctorsBySpecialtyService = (specialtyId, query = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const id = parseInt(specialtyId, 10);
            if (Number.isNaN(id)) {
                return resolve({ errCode: 1, errMessage: 'specialtyId không hợp lệ' });
            }
            const safeLimit = clampLimit(query.limit, 15, 50);

            const users = await db.User.findAll({
                where: { roleId: 'R2' },
                attributes: ['id', 'firstName', 'lastName', 'positionId', 'gender'],
                include: buildDoctorIncludes({ province: query.province }),
                raw: false,
                nest: true
            });

            let list = users
                .map((u) => formatDoctorRecord(u))
                .filter((d) => Number(d.specialtyId) === id);

            if (query.maxPrice !== undefined && String(query.maxPrice).trim() !== '' && !Number.isNaN(Number(query.maxPrice))) {
                list = list.filter((d) => d.priceVnd !== null && d.priceVnd <= Number(query.maxPrice));
            }

            list.sort((a, b) => b.bookingCount - a.bookingCount || a.doctorId - b.doctorId);
            const sliced = list.slice(0, safeLimit);

            resolve({ errCode: 0, specialtyId: id, total: list.length, returned: sliced.length, data: sliced });
        } catch (e) {
            reject(e);
        }
    });
};

// 7. Thống kê tổng quan chính xác
let getBotStatsOverviewService = (query = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const todayDate = normalizeDateVN('hôm nay', true);
            const users = await db.User.findAll({
                where: { roleId: 'R2' },
                attributes: ['id'],
                include: buildDoctorIncludes({ province: query.province, specialty: query.specialty }),
                raw: false,
                nest: true
            });

            const list = users.map((u) => formatDoctorRecord(u));
            const doctorIds = list.map((d) => d.doctorId);
            const clinicSet = new Set(list.map((d) => d.clinicId).filter(Boolean));
            const specialtySet = new Set(list.map((d) => d.specialtyId).filter(Boolean));
            const prices = list.map((d) => d.priceVnd).filter((p) => p !== null);

            let doctorsAvailableToday = 0;
            if (doctorIds.length > 0) {
                const todaySchedules = await db.Schedule.findAll({
                    where: { date: todayDate, doctorId: { [Op.in]: doctorIds } },
                    attributes: ['doctorId'],
                    raw: true
                });
                doctorsAvailableToday = new Set(todaySchedules.map((s) => s.doctorId)).size;
            }

            resolve({
                errCode: 0,
                todayDate,
                filters: {
                    province: query.province || null,
                    specialty: query.specialty || null
                },
                data: {
                    totalDoctors: doctorIds.length,
                    totalClinics: clinicSet.size,
                    totalSpecialties: specialtySet.size,
                    doctorsAvailableToday,
                    minPriceVnd: prices.length ? Math.min(...prices) : null,
                    maxPriceVnd: prices.length ? Math.max(...prices) : null
                }
            });
        } catch (e) {
            reject(e);
        }
    });
};

// Helper: Tra cứu User đã đăng nhập từ conversationId (bảng OwlleeSessions)
const resolveUserByConversationId = async (conversationId) => {
    const convId = String(conversationId || '').trim();
    if (!convId) return null;
    const session = await db.OwlleeSession.findOne({
        where: { conversationId: convId },
        attributes: ['userId'],
        raw: true
    });
    if (!session || !session.userId) return null;
    return db.User.findOne({
        where: { id: session.userId },
        attributes: ['id', 'firstName', 'lastName', 'email', 'phonenumber', 'address', 'gender'],
        raw: true
    });
};

// 7b. Đổi mã 1 lần dùng (AES-256-GCM turn_code) -> short-lived Authorization Bearer token + OAuth2 Replay Revocation (RFC 6749 4.1.2)
let exchangeBotTurnCodeService = (turnCode) => {
    return new Promise(async (resolve, reject) => {
        try {
            // Lớp 1 (RAM — 0 DB query): Giải mã AES-256-GCM & kiểm tra chữ ký AuthTag + hạn dùng
            const decrypted = JWTAction.decryptBotTurnCode(turnCode);
            if (!decrypted) {
                return resolve({
                    errCode: 401,
                    ok: false,
                    failure_reason: 'turn_code không hợp lệ, bị chỉnh sửa hoặc đã hết hạn.'
                });
            }

            const now = new Date();
            const jti = `jti_${crypto.randomBytes(16).toString('hex')}`;

            // Lớp 2 (Atomic lock ở MySQL): chỉ đổi được đúng 1 lần duy nhất cho đúng (nonce, userId)
            const [updatedCount] = await db.BotTurnCode.update(
                { usedAt: now, issuedJti: jti },
                {
                    where: {
                        code: decrypted.nonce,
                        userId: decrypted.userId,
                        usedAt: null,
                        revokedAt: null,
                        expiresAt: { [Op.gt]: now }
                    }
                }
            );

            if (updatedCount !== 1) {
                // OAuth2 RFC 6749 Mục 4.1.2: Nếu nonce này ĐÃ TỪNG được đổi trước đó -> phát hiện Replay Attack -> THU HỒI ngay short_lived_token đã cấp ở lần 1!
                const [revokedCount] = await db.BotTurnCode.update(
                    { revokedAt: now },
                    {
                        where: {
                            code: decrypted.nonce,
                            usedAt: { [Op.ne]: null },
                            revokedAt: null
                        }
                    }
                );
                if (revokedCount > 0) {
                    console.warn(`[SECURITY ALERT] Replay attack detected on turn_code nonce=${decrypted.nonce}! Revoked issued short_lived_token.`);
                }
                return resolve({
                    errCode: 401,
                    ok: false,
                    revoked: revokedCount > 0,
                    failure_reason: revokedCount > 0
                        ? 'Phát hiện sử dụng lại turn_code — đã lập tức thu hồi token liên quan!'
                        : 'turn_code đã được sử dụng, không tồn tại hoặc đã hết hạn.'
                });
            }

            const ttlSeconds = Math.max(15, Math.min(300, parseInt(process.env.BOT_TURN_TOKEN_TTL_SECONDS || '60', 10) || 60));
            const shortToken = JWTAction.createBotTurnToken(
                { id: decrypted.userId, conversationId: decrypted.conversationId || null, jti },
                ttlSeconds
            );

            resolve({
                errCode: 0,
                ok: true,
                auth_header: `Bearer ${shortToken}`,
                token_type: 'Bearer',
                expires_in: ttlSeconds
            });
        } catch (e) {
            reject(e);
        }
    });
};

// 8. Kiểm tra phiên chat Owllee có thuộc User đã đăng nhập hay không (ưu tiên bot_turn token > conversationId)
let getBotSessionUserService = (conversationId, botTurnUser = null) => {
    return new Promise(async (resolve, reject) => {
        try {
            let user = null;
            if (botTurnUser && botTurnUser.id) {
                user = await db.User.findOne({
                    where: { id: parseInt(botTurnUser.id, 10) },
                    attributes: ['id', 'firstName', 'lastName', 'email', 'phonenumber', 'address', 'gender'],
                    raw: true
                });
            }
            if (!user && conversationId) {
                user = await resolveUserByConversationId(conversationId);
            }
            if (!user && !conversationId) {
                return resolve({ errCode: 1, errMessage: 'Thiếu Authorization bot_turn hoặc conversationId' });
            }
            if (!user) {
                return resolve({
                    errCode: 0,
                    isLoggedIn: false,
                    data: null
                });
            }
            resolve({
                errCode: 0,
                isLoggedIn: true,
                authSource: botTurnUser && botTurnUser.id ? 'bot_turn_token' : 'conversation_session',
                data: {
                    patientId: user.id,
                    fullName: `${user.lastName || ''} ${user.firstName || ''}`.trim() || null,
                    email: user.email || null,
                    phoneNumber: user.phonenumber || null,
                    address: user.address || null,
                    gender: user.gender || null
                }
            });
        } catch (e) {
            reject(e);
        }
    });
};

// 8a. Tra cứu lịch hẹn của bệnh nhân (ưu tiên số 1: bot_turn token -> chống Prompt Injection đổi patientId)
let getBotPatientBookingsService = (patientId, status = 'all', options = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            let id = NaN;
            if (options.botTurnUser && options.botTurnUser.id) {
                id = parseInt(options.botTurnUser.id, 10);
            }
            if (Number.isNaN(id) && patientId) {
                id = parseInt(patientId, 10);
            }
            if (Number.isNaN(id) && options.conversationId) {
                const sessionUser = await resolveUserByConversationId(options.conversationId);
                if (sessionUser) id = sessionUser.id;
            }
            if (Number.isNaN(id) && options.email) {
                const cleanEmail = String(options.email).trim().toLowerCase();
                const found = await db.User.findOne({
                    where: { email: cleanEmail },
                    attributes: ['id', 'password'],
                    raw: true
                });
                if (found && found.password) {
                    return resolve({
                        errCode: 7,
                        errMessage: 'Email này đã được đăng ký tài khoản BookingCare. Vui lòng đăng nhập để xem lịch hẹn của bạn!'
                    });
                }
                if (found) id = found.id;
            }
            if (Number.isNaN(id)) {
                return resolve({
                    errCode: 2,
                    errMessage: 'Không tìm thấy thông tin bệnh nhân. Vui lòng đăng nhập hoặc cung cấp email đã dùng để đặt lịch.'
                });
            }

            const where = { patientId: id };
            if (status === 'upcoming') where.statusId = { [Op.in]: ['S1', 'S2'] };
            else if (status === 'history') where.statusId = { [Op.in]: ['S3', 'S4', 'S5'] };

            const bookings = await db.Booking.findAll({
                where,
                attributes: ['id', 'date', 'timeType', 'statusId', 'reason', 'doctorId', 'clinicId', 'paymentId'],
                include: [
                    { model: db.User, as: 'doctorBookingData', attributes: ['firstName', 'lastName'], required: false },
                    { model: db.Clinic, as: 'clinicBookingData', attributes: ['name'], required: false },
                    { model: db.Allcode, as: 'timeTypeDataPatient', attributes: ['valueVi'], required: false },
                    { model: db.Allcode, as: 'statusData', attributes: ['valueVi'], required: false }
                ],
                order: [['id', 'DESC']],
                limit: 20,
                raw: false,
                nest: true
            });

            const data = bookings.map((b) => ({
                bookingId: b.id,
                date: b.date,
                timeType: b.timeType,
                timeLabel: b.timeTypeDataPatient?.valueVi || b.timeType,
                statusCode: b.statusId,
                statusLabel: b.statusData?.valueVi || b.statusId,
                reason: b.reason || null,
                doctorId: b.doctorId,
                doctorName: b.doctorBookingData
                    ? `${b.doctorBookingData.lastName || ''} ${b.doctorBookingData.firstName || ''}`.trim()
                    : null,
                clinicName: b.clinicBookingData?.name || null
            }));

            resolve({ errCode: 0, patientId: id, status, total: data.length, data });
        } catch (e) {
            reject(e);
        }
    });
};

// 8b. Đặt lịch khám mới (ưu tiên số 1: bot_turn token sống 60s -> patientId -> conversationId -> email Guest Option C)
let createBotBookingService = (payload = {}, options = {}) => {
    return new Promise(async (resolve, reject) => {
        try {
            const normalizedDate = normalizeDateVN(payload.date, false);
            if (!normalizedDate) {
                return resolve({ errCode: 1, errMessage: 'Ngày khám không hợp lệ (dùng DD/MM/YYYY, hôm nay hoặc ngày mai).' });
            }

            const doctorId = parseInt(payload.doctorId, 10);
            if (Number.isNaN(doctorId)) {
                return resolve({ errCode: 1, errMessage: 'doctorId không hợp lệ.' });
            }

            // Tìm bệnh nhân theo thứ tự ưu tiên: botTurnUser (đã đổi từ turn_code) -> patientId -> conversationId -> email (Guest Option C)
            let patient = null;
            if (options.botTurnUser && options.botTurnUser.id) {
                patient = await db.User.findOne({
                    where: { id: parseInt(options.botTurnUser.id, 10) },
                    attributes: ['id', 'firstName', 'lastName', 'email', 'phonenumber'],
                    raw: true
                });
            }
            if (!patient && payload.patientId) {
                patient = await db.User.findOne({
                    where: { id: parseInt(payload.patientId, 10) },
                    attributes: ['id', 'firstName', 'lastName', 'email', 'phonenumber'],
                    raw: true
                });
            }
            if (!patient && (payload.conversationId || payload.conversation_id)) {
                patient = await resolveUserByConversationId(payload.conversationId || payload.conversation_id);
            }
            if (!patient && payload.email) {
                const cleanEmail = String(payload.email).trim().toLowerCase();
                patient = await db.User.findOne({
                    where: { email: cleanEmail },
                    attributes: ['id', 'firstName', 'lastName', 'email', 'phonenumber', 'password'],
                    raw: true
                });
                // Chặn khách chưa đăng nhập đặt lịch ké vào email của tài khoản đã có mật khẩu thật
                if (patient && patient.password) {
                    return resolve({
                        errCode: 7,
                        errMessage: 'Email này đã được đăng ký tài khoản BookingCare. Vui lòng đăng nhập để đặt lịch khám!'
                    });
                }
                if (!patient && payload.fullName) {
                    const nameParts = String(payload.fullName).trim().split(/\s+/);
                    const firstName = nameParts.pop() || 'Khách';
                    const lastName = nameParts.join(' ');
                    const createdGuest = await db.User.create({
                        email: cleanEmail,
                        firstName,
                        lastName,
                        phonenumber: String(payload.phoneNumber || payload.phonenumber || '').trim() || null,
                        roleId: 'R3',
                        password: null, // Guest User (có thể nâng cấp thành tài khoản thật khi đăng ký sau)
                        isVerified: 1
                    });
                    patient = {
                        id: createdGuest.id,
                        firstName: createdGuest.firstName,
                        lastName: createdGuest.lastName,
                        email: createdGuest.email,
                        phonenumber: createdGuest.phonenumber
                    };
                }
            }

            if (!patient) {
                return resolve({ errCode: 2, errMessage: 'Vui lòng cung cấp patientId hoặc (email + fullName) để đặt lịch khám.' });
            }

            // Phương án C — Chống spam giữ slot: mỗi tài khoản/email chỉ được giữ tối đa 1 đơn S1 (chờ thanh toán) trong 15 phút
            const fifteenMinsAgo = moment().subtract(15, 'minutes').toDate();
            const pendingBookingCount = await db.Booking.count({
                where: {
                    patientId: patient.id,
                    statusId: 'S1',
                    createdAt: { [Op.gte]: fifteenMinsAgo }
                }
            });
            if (pendingBookingCount >= 1) {
                return resolve({
                    errCode: 6,
                    errMessage: 'Bạn đang có 1 lịch hẹn chờ thanh toán (hiệu lực 15 phút). Vui lòng hoàn tất thanh toán đơn cũ trước khi đặt lịch mới!'
                });
            }

            // Tự động lấy clinicId & tên bác sĩ từ DB
            const doctorInfo = await db.Doctor_infor.findOne({
                where: { doctorId },
                attributes: ['clinicId', 'specialtyId', 'priceId'],
                include: [
                    { model: db.Clinic, as: 'clinicData', attributes: ['name'], required: false },
                    { model: db.Allcode, as: 'priceTypeData', attributes: ['valueVi'], required: false }
                ],
                raw: false,
                nest: true
            });

            const fullName = payload.fullName || `${patient.lastName || ''} ${patient.firstName || ''}`.trim() || 'BN';
            const res = await patientService.postBookAppointmentService({
                ...payload,
                doctorId,
                patientId: patient.id,
                clinicId: payload.clinicId || doctorInfo?.clinicId || null,
                fullName,
                date: normalizedDate,
                paymentId: payload.paymentId || 'PAY1'
            });

            if (res && res.errCode === 0) {
                res.data = {
                    ...res.data,
                    doctorId,
                    patientId: patient.id,
                    patientName: fullName,
                    clinicName: doctorInfo?.clinicData?.name || null,
                    priceVnd: doctorInfo?.priceTypeData?.valueVi ? Number(doctorInfo.priceTypeData.valueVi) : null,
                    date: normalizedDate,
                    timeType: payload.timeType
                };
            }

            resolve(res);
        } catch (e) {
            reject(e);
        }
    });
};

module.exports = {
    getBotDoctorsService,
    getBotDoctorDetailService,
    getBotAvailableDoctorsService,
    getBotDoctorSlotsService,
    getBotClinicsService,
    getBotDoctorsByClinicService,
    getBotSpecialtiesService,
    getBotDoctorsBySpecialtyService,
    getBotStatsOverviewService,
    exchangeBotTurnCodeService,
    getBotSessionUserService,
    getBotPatientBookingsService,
    createBotBookingService
};
