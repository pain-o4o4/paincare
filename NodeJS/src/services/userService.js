
import JWTAction from "../middleware/JWTAction";
import db from "../../models/index"
import bcrypt from "bcryptjs";
import emailService from "./emailService";
import jwt from "jsonwebtoken";
import { parseImageFromDb, uploadImageToCloudinary, replaceImageOnCloudinary } from "../utils/imageUtils";

const REGISTER_OTP_EXPIRE_MS = 5 * 60 * 1000;
const MAX_VERIFY_ATTEMPTS = 5;
const MAX_RESEND_COUNT = 3;

const generateVerificationCode = () => `${Math.floor(100000 + Math.random() * 900000)}`;
const isValidEmailFormat = (email) => /\S+@\S+\.\S+/.test(email);
const generateRegistrationSessionToken = (email) => jwt.sign(
    { email, scope: "register-otp" },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: "30m" }
);
const removeRegistration = async (email) => db.Registration.destroy({ where: { email } });

let initiateRegisterService = (data) => {
    return new Promise(async (resolve, reject) => {
        try {
            let normalizedEmail = (data.email || "").trim().toLowerCase();
            if (!normalizedEmail || !data.password || !data.firstName || !data.lastName
                || !data.address || !data.phonenumber || !data.gender) {
                resolve({ errCode: 1, errMessage: "Missing required parameters!" });
                return;
            }
            if (!isValidEmailFormat(normalizedEmail)) {
                resolve({ errCode: 2, errMessage: "Invalid email format!" });
                return;
            }

            let existingUser = await db.User.findOne({ where: { email: normalizedEmail } });
            if (existingUser && existingUser.password) {
                resolve({ errCode: 3, errMessage: "The email is already in use. Please try another email!" });
                return;
            }

            let code = generateVerificationCode();
            let hashPasswordFromBcrypt = await hashUserPassword(data.password);
            let currentOtp = await db.Registration.findOne({ where: { email: normalizedEmail } });

            await db.Registration.upsert({
                email: normalizedEmail,
                code,
                expiresAt: new Date(Date.now() + REGISTER_OTP_EXPIRE_MS),
                attempts: 0,
                resendCount: currentOtp ? currentOtp.resendCount : 0,
                payload: JSON.stringify({
                    email: normalizedEmail,
                    password: hashPasswordFromBcrypt,
                    firstName: data.firstName,
                    lastName: data.lastName,
                    address: data.address,
                    phonenumber: data.phonenumber,
                    gender: data.gender,
                    image: data.avatar || null,
                    roleId: "R3",
                    positionId: "P0"
                })
            });

            await emailService.sendRegisterVerificationCodeEmail({
                receiverEmail: normalizedEmail,
                code,
                expireMinutes: 5
            });

            resolve({
                errCode: 0,
                errMessage: "Verification code sent successfully!",
                registrationSessionToken: generateRegistrationSessionToken(normalizedEmail)
            });
        } catch (error) {
            reject(error);
        }
    });
}

let resendRegisterVerificationCodeService = (email) => {
    return new Promise(async (resolve, reject) => {
        try {
            let normalizedEmail = (email || "").trim().toLowerCase();
            if (!normalizedEmail) {
                resolve({ errCode: 1, errMessage: "Missing required parameter: email!" });
                return;
            }

            const otpRecord = await db.Registration.findOne({ where: { email: normalizedEmail } });
            if (!otpRecord) {
                resolve({ errCode: 2, errMessage: "Registration session not found. Please register again!" });
                return;
            }

            if (otpRecord.resendCount >= MAX_RESEND_COUNT) {
                await removeRegistration(normalizedEmail);
                resolve({ errCode: 3, errMessage: "Resend limit exceeded. Please register again!" });
                return;
            }

            const code = generateVerificationCode();
            otpRecord.code = code;
            otpRecord.expiresAt = new Date(Date.now() + REGISTER_OTP_EXPIRE_MS);
            otpRecord.attempts = 0;
            otpRecord.resendCount = otpRecord.resendCount + 1;
            await otpRecord.save();

            await emailService.sendRegisterVerificationCodeEmail({
                receiverEmail: normalizedEmail,
                code,
                expireMinutes: 5
            });

            resolve({ errCode: 0, errMessage: "Verification code resent successfully!" });
        } catch (error) {
            reject(error)
        }
    })
}

let verifyRegisterService = (data) => {
    return new Promise(async (resolve, reject) => {
        try {
            let normalizedEmail = (data.email || "").trim().toLowerCase();
            const verificationCode = `${data.verificationCode || ""}`.trim();
            if (!normalizedEmail || !verificationCode) {
                resolve({ errCode: 1, errMessage: "Missing required parameters!" });
                return;
            }

            const otpRecord = await db.Registration.findOne({ where: { email: normalizedEmail } });
            if (!otpRecord) {
                resolve({ errCode: 2, errMessage: "Verification session not found!" });
                return;
            }

            if (new Date(otpRecord.expiresAt).getTime() < Date.now()) {
                await removeRegistration(normalizedEmail);
                resolve({ errCode: 3, errMessage: "Verification code has expired!" });
                return;
            }

            if (otpRecord.attempts >= MAX_VERIFY_ATTEMPTS) {
                await removeRegistration(normalizedEmail);
                resolve({ errCode: 4, errMessage: "Too many failed attempts. Please register again!" });
                return;
            }

            if (`${otpRecord.code}` !== verificationCode) {
                otpRecord.attempts = otpRecord.attempts + 1;
                await otpRecord.save();
                resolve({
                    errCode: 5,
                    errMessage: "Verification code is incorrect!",
                    attemptsLeft: Math.max(0, MAX_VERIFY_ATTEMPTS - otpRecord.attempts)
                });
                return;
            }

            const existingUser = await db.User.findOne({ where: { email: normalizedEmail } });
            if (existingUser && existingUser.password) {
                await removeRegistration(normalizedEmail);
                resolve({ errCode: 6, errMessage: "The email is already in use. Please login instead." });
                return;
            }

            const payload = JSON.parse(otpRecord.payload || "{}");
            let imageUrl = await uploadImageToCloudinary(payload.image, 'users');
            let createdUser;
            if (existingUser && !existingUser.password) {
                // Nâng cấp tài khoản Khách vãng lai (đã đặt lịch qua Bot với password: null) thành tài khoản chính thức
                existingUser.password = payload.password;
                existingUser.firstName = payload.firstName;
                existingUser.lastName = payload.lastName;
                existingUser.address = payload.address;
                existingUser.phonenumber = payload.phonenumber;
                existingUser.gender = payload.gender;
                if (imageUrl) existingUser.image = imageUrl;
                existingUser.isVerified = true;
                await existingUser.save();
                createdUser = existingUser;
            } else {
                createdUser = await db.User.create({
                    email: payload.email,
                    password: payload.password,
                    firstName: payload.firstName,
                    lastName: payload.lastName,
                    address: payload.address,
                    phonenumber: payload.phonenumber,
                    gender: payload.gender,
                    image: imageUrl,
                    roleId: payload.roleId || "R3",
                    positionId: payload.positionId || "P0",
                    isVerified: true
                });
            }
            await removeRegistration(normalizedEmail);

            const jwtPayload = { id: createdUser.id, email: createdUser.email, roleId: createdUser.roleId };
            resolve({
                errCode: 0,
                errMessage: "Register and verify account successfully!",
                user: {
                    id: createdUser.id,
                    email: createdUser.email,
                    roleId: createdUser.roleId,
                    firstName: createdUser.firstName,
                    lastName: createdUser.lastName,
                    address: createdUser.address,
                    phonenumber: createdUser.phonenumber,
                    isVerified: true
                },
                token: JWTAction.createJWT(jwtPayload),
                refreshToken: JWTAction.createRefreshToken(jwtPayload)
            });
        } catch (error) {
            reject(error)
        }
    })
}

let createRegisterService = (data) => verifyRegisterService(data);
let handleUserLogin = (email, password) => {
    return new Promise(async (resolve, reject) => {
        try {
            let userData = {};
            let userExist = await checkUserEmail(email);
            if (userExist) {
                let user = await db.User.findOne({
                    where: { email: email },
                    attributes: [
                        "id", "email", "roleId", "password",
                        "firstName", "lastName", "address",
                        "image", "phonenumber", "isVerified"
                    ],
                    raw: true
                });

                if (user && user.image) {
                    user.image = parseImageFromDb(user.image);
                }

                if (user) {
                    if (user.roleId === 'R3' && user.isVerified === false) {
                        userData.errCode = 4;
                        userData.errMessage = `Account is not verified yet!`;
                        resolve(userData);
                        return;
                    }
                    let check = await bcrypt.compareSync(password, user.password);
                    if (check) {
                        // TẠO TOKEN
                        let payload = {
                            id: user.id,
                            email: user.email,
                            roleId: user.roleId
                        };
                        let token = JWTAction.createJWT(payload);
                        let refreshToken = JWTAction.createRefreshToken(payload);

                        userData.errCode = 0;
                        userData.errMessage = `OK`;
                        delete user.password;
                        userData.user = user;
                        userData.token = token; // Access Token
                        userData.refreshToken = refreshToken; // Refresh Token
                    } else {
                        userData.errCode = 2;
                        userData.errMessage = `Wrong password!`;
                    }

                } else {
                    userData.errCode = 3;
                    userData.errMessage = `User's not found!`;
                }
            } else {
                userData.errCode = 1;
                userData.errMessage = `Your email doesn't exist in our system. Please try other email!`;
            }
            resolve(userData);
        } catch (error) {
            reject(error);
        }
    }
    )
}
let checkUserEmail = (email) => {
    return new Promise(async (resolve, reject) => {
        try {
            let user = await db.User.findOne({
                where: { email: email }

            });
            if (user) {
                resolve(true);
            } else {
                resolve(false);
            }
        } catch (error) {
            reject(error);
        }
    });

}
let getAllUsers = (userId) => {
    return new Promise(async (resolve, reject) => {
        try {
            let users = `Don't have users!`;
            if (userId && userId.toUpperCase() === 'ALL') {
                users = await db.User.findAll({
                    attributes: {
                        exclude: ['password']
                    }
                });
                if (users && users.length > 0) {
                    users = users.map(item => {
                        if (item.image) {
                            item.image = parseImageFromDb(item.image);
                        }
                        return item;
                    });
                }
            } else if (userId && userId !== 'ALL') {
                {
                    users = await db.User.findOne({
                        where: { id: userId },
                        attributes: {
                            exclude: ['password']
                        }
                    });
                    if (users && users.image) {
                        users.image = parseImageFromDb(users.image);
                    }
                }
            }
            resolve(users);
        } catch (error) {
            reject(error);
        }
    });
}
let hashUserPassword = (password) => {
    return new Promise(async (resolve, reject) => {
        try {
            const salt = bcrypt.genSaltSync(10);
            const hashPassword = bcrypt.hashSync(password, salt);
            resolve(hashPassword);
        } catch (error) {
            reject(error);
        }
    });
};
let createNewUser = (data) => {
    return new Promise(async (resolve, reject) => {
        try {
            let check = await checkUserEmail(data.email);
            if (check === true) {
                resolve({
                    errCode: 1,
                    errMessage: "The email is already in use. Please try another email!"
                });
            }
            else {
                let hashPasswordFromBcrypt = await hashUserPassword(data.password);
                let imageUrl = await uploadImageToCloudinary(data.avatar, 'users');
                await db.User.create({
                    email: data.email,
                    password: hashPasswordFromBcrypt,
                    firstName: data.firstName,
                    lastName: data.lastName,
                    address: data.address,
                    phonenumber: data.phonenumber,
                    gender: data.gender,
                    image: imageUrl,
                    roleId: data.roleId,
                    positionId: data.positionId,
                    isVerified: true
                })
                // console.log(">>> check data from service: ", data);
                // console.log(">>> check hash password: ", hashPasswordFromBcrypt);
                resolve({
                    errCode: 0,
                    errmessage: "OK: A new user was update in DataBase"
                });
            }
        } catch (error) {
            reject(error);
        }
    })
}
let deleteUserById = (id, force = false) => {
    return new Promise(async (resolve, reject) => {
        try {
            let user = await db.User.findOne({
                where: { id: id },
                raw: false
            });

            if (!user) {
                resolve({
                    errCode: 1,
                    errMessage: "User not found!"
                });
                return;
            }

            // CHECK FOR DEPENDENCIES IF NOT FORCED
            if (!force) {
                let hasData = false;
                // 1. Doctor role
                if (user.roleId === 'R2') {
                    let hasSchedules = await db.Schedule.findOne({ where: { doctorId: id } });
                    let hasBookings = await db.Booking.findOne({ where: { doctorId: id } });
                    if (hasSchedules || hasBookings) hasData = true;
                }
                // 2. Patient or Admin role (Admins can also book as patients)
                if (user.roleId === 'R3' || user.roleId === 'R1') {
                    let hasBookings = await db.Booking.findOne({ where: { patientId: id } });
                    
                    if (hasBookings) hasData = true;
                }

                if (hasData) {
                    resolve({
                        errCode: 5,
                        errMessage: "This user has associated medical records (schedules, appointments, or history). Soft deleting will hide the user but preserve these records. Do you want to proceed?"
                    });
                    return;
                }
            }

            // SOFT DELETE (Paranoid mode)
            await user.destroy();
            resolve({
                errCode: 0,
                errMessage: "User deleted successfully!"
            });

        } catch (error) {
            reject(error);
        }
    })
}

let updateUserData = (data) => {
    return new Promise(async (resolve, reject) => {
        try {
            if (!data.id || !data.roleId || !data.positionId || !data.gender) {
                resolve({
                    errCode: 1,
                    errMessage: "Missing required parameters!"
                });
            }
            let user = await db.User.findOne({
                where: { id: data.id },
                raw: false
            });
            if (user) {
                user.firstName = data.firstName;
                user.lastName = data.lastName;
                user.phonenumber = data.phonenumber;
                user.address = data.address;
                user.roleId = data.roleId;
                user.positionId = data.positionId;
                user.gender = data.gender;
                if (data.avatar) {
                    let imageUrl = await replaceImageOnCloudinary(data.avatar, user.image, 'users');
                    user.image = imageUrl;
                }
                await user.save();
            } else {
                resolve({
                    errCode: 2,
                    errMessage: "User not found!"
                });
            }
            resolve({
                errCode: 0,
                errMessage: "OK"
            });
        } catch (error) {
            reject(error);
        }
    })
}
let getAllCodeService = (type) => {
    return new Promise(async (resolve, reject) => {
        try {
            let res;

            if (!type) {
                res = await db.Allcode.findAll();
            } else {
                res = await db.Allcode.findAll({
                    where: { type: type }
                });
            }

            resolve({
                errCode: 0,
                data: res
            });

        } catch (error) {
            reject(error);
        }
    });
};

let handleRefreshTokenService = (token) => {
    return new Promise(async (resolve, reject) => {
        try {
            // 1. Kiểm tra thẻ căn cước có thật không?
            let decoded = JWTAction.verifyRefreshToken(token);
            if (decoded) {
                // 2. Nếu thật -> Tạo thẻ tạm mới (Access Token)
                let payload = {
                    id: decoded.id,
                    email: decoded.email,
                    roleId: decoded.roleId
                };
                let newAccessToken = JWTAction.createJWT(payload);

                resolve({
                    errCode: 0,
                    newAccessToken: newAccessToken
                });
            } else {
                resolve({
                    errCode: -1,
                    errMessage: "Refresh Token không hợp lệ hoặc đã hết hạn!"
                });
            }
        } catch (e) {
            reject(e);
        }
    });
};

let handleForgotPasswordService = (email, language = 'vi') => {
    return new Promise(async (resolve, reject) => {
        try {
            if (!email) {
                return resolve({ errCode: 1, errMessage: language === 'vi' ? 'Vui lòng cung cấp email!' : 'Please provide an email!' });
            }

            // 1. Tìm User
            let user = await db.User.findOne({
                where: { email: email.trim().toLowerCase() },
                attributes: ['id', 'email', 'password']
            });

            if (!user) {
                return resolve({ errCode: 2, errMessage: language === 'vi' ? 'Email không tồn tại trong hệ thống!' : 'Email does not exist!' });
            }

            // 2. Tạo khóa Secret động: Secret hệ thống + password hiện tại của user
            const secret = process.env.JWT_SECRET + user.password;

            // 3. Tạo JWT Token dùng trong 15 phút
            const token = jwt.sign(
                { id: user.id, email: user.email }, 
                secret, 
                { expiresIn: '15m' }
            );

            // 4. Tạo đường link gửi về mail (lấy từ process.env.URL_REACT)
            const reactUrl = process.env.URL_REACT || 'http://localhost:3000';
            const resetLink = `${reactUrl}/reset-password?id=${user.id}&token=${token}`;

            // 5. Gửi email thông qua emailService
            await emailService.sendResetPasswordEmail({
                receiverEmail: user.email,
                resetLink: resetLink,
                language: language
            });

            resolve({
                errCode: 0,
                errMessage: language === 'vi' ? 'Một liên kết khôi phục mật khẩu đã được gửi đến email của bạn!' : 'A password reset link has been sent to your email!'
            });
        } catch (error) {
            reject(error);
        }
    });
};

let handleResetPasswordService = (userId, token, newPassword, language = 'vi') => {
    return new Promise(async (resolve, reject) => {
        try {
            if (!userId || !token || !newPassword) {
                return resolve({ errCode: 1, errMessage: language === 'vi' ? 'Thiếu tham số bắt buộc!' : 'Missing required parameters!' });
            }

            // 1. Tìm user theo ID và lấy trường password rõ ràng
            let user = await db.User.findOne({
                where: { id: userId },
                attributes: ['id', 'email', 'password'],
                raw: false
            });

            if (!user) {
                return resolve({ errCode: 2, errMessage: language === 'vi' ? 'Tài khoản không tồn tại!' : 'User not found!' });
            }

            // 2. Kiểm tra mật khẩu mới có trùng mật khẩu cũ không
            let isSamePassword = bcrypt.compareSync(newPassword, user.password);
            if (isSamePassword) {
                return resolve({
                    errCode: 4,
                    errMessage: language === 'vi' 
                        ? 'Mật khẩu mới không được trùng mật khẩu cũ!' 
                        : 'New password cannot be the same as the old password!'
                });
            }

            // 3. Tạo lại chính xác chuỗi Secret động bằng password cũ trong DB
            const secret = process.env.JWT_SECRET + user.password;

            try {
                // 4. Xác thực JWT token
                jwt.verify(token, secret);

                // 5. Token hoàn toàn hợp lệ -> Tiến hành hash mật khẩu mới và cập nhật (Cần await vì hashUserPassword là Promise)
                user.password = await hashUserPassword(newPassword);
                await user.save();

                resolve({
                    errCode: 0,
                    errMessage: language === 'vi' ? 'Mật khẩu đã được khôi phục thành công! Vui lòng đăng nhập lại.' : 'Password reset successful! Please login again.'
                });
            } catch (jwtError) {
                console.error(">>> JWT Verification failed in handleResetPasswordService:", jwtError);
                return resolve({
                    errCode: 3,
                    errMessage: language === 'vi' ? 'Đường dẫn khôi phục không hợp lệ hoặc đã hết hạn!' : 'Reset link is invalid or expired!'
                });
            }
        } catch (error) {
            reject(error);
        }
    });
};

export default {
    initiateRegisterService: initiateRegisterService,
    resendRegisterVerificationCodeService: resendRegisterVerificationCodeService,
    verifyRegisterService: verifyRegisterService,
    createRegisterService: createRegisterService,
    handleUserLogin: handleUserLogin,
    checkUserEmail: checkUserEmail,
    getAllUsers: getAllUsers,
    createNewUser: createNewUser,
    deleteUserById: deleteUserById,
    updateUserData: updateUserData,
    getAllCodeService: getAllCodeService,
    hashUserPassword: hashUserPassword,
    handleRefreshTokenService: handleRefreshTokenService,
    handleForgotPasswordService: handleForgotPasswordService,
    handleResetPasswordService: handleResetPasswordService
};
