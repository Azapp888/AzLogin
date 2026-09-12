const nodemailer = require('nodemailer');
const imageToBase64 = require('./image-to-base64');
require('dotenv').config();

/**
 * 邮件发送工具类
 * 支持QQ邮箱和163邮箱，优先使用 SSL 465 端口，可根据环境变量 SMTP_PORT 自定义
 */
class EmailService {
    constructor() {
        // 根据邮箱类型选择SMTP配置
        const emailConfig = this.getEmailConfig();
        this.transporter = nodemailer.createTransport(emailConfig);
    }

    /**
     * 获取邮箱SMTP配置
     * 支持QQ邮箱和163邮箱
     */
    getEmailConfig() {
        const emailUser = process.env.SMTP_USER;
        let host, port;

        if (emailUser && emailUser.includes('@qq.com')) {
            // QQ邮箱配置
            host = 'smtp.qq.com';
            port = 465;
        } else if (emailUser && emailUser.includes('@163.com')) {
            // 163邮箱配置
            host = 'smtp.163.com';
            port = 465;
        } else {
            // 默认使用QQ邮箱配置
            host = 'smtp.qq.com';
            port = 465;
        }

        // 优先使用环境变量 SMTP_PORT，否则用 465（SSL）
        const finalPort = parseInt(process.env.SMTP_PORT, 10) || port;
        const isSecure = finalPort === 465;

        return {
            host: host,
            port: finalPort,
            secure: isSecure,
            auth: {
                user: process.env.SMTP_USER, // 发件人邮箱
                pass: process.env.SMTP_PASS  // 邮箱授权码（非登录密码）
            }
        };
    }

    /**
     * 发送验证码邮件
     * @param {string} toEmail - 收件人邮箱
     * @param {string} code - 6位验证码
     * @returns {Promise<boolean>} - 发送是否成功
     */
    async sendVerificationCode(toEmail, code) {
        const mailOptions = {
            from: `"Azapp 账号系统" <${process.env.SMTP_USER}>`,
            to: toEmail,
            subject: '【Azapp 账号验证码】',
            html: this.getEmailTemplate(code)
        };

        try {
            await this.transporter.sendMail(mailOptions);
            console.log(`验证码邮件已发送至: ${toEmail}`);
            return true;
        } catch (error) {
            console.error('邮件发送失败:', error.message);
            throw error; // 向上层抛异常，让路由层返回正确错误响应
        }
    }

    /**
     * 获取邮件HTML模板
     * @param {string} code - 验证码
     * @returns {string} - HTML模板
     */
    getEmailTemplate(code) {
        const logoBase64 = imageToBase64();
        return `
            <div style="max-width: 600px; margin: 0 auto; padding: 20px; font-family: Arial, sans-serif;">
                <div style="text-align: center; padding: 20px 0;">
                    <img src="${logoBase64}" alt="Azapp Logo" style="max-width: 200px; height: auto; margin-bottom: 15px;">
                </div>
                <div style="background-color: #f5f5f5; padding: 30px; border-radius: 8px;">
                    <p style="font-size: 16px; color: #333; margin: 0 0 20px 0;">
                        您好，
                    </p>
                    <p style="font-size: 16px; color: #333; margin: 0 0 20px 0;">
                        您正在使用邮箱验证码登录/注册 Azapp 账号，验证码为：
                    </p>
                    <div style="text-align: center; margin: 30px 0;">
                        <span style="display: inline-block; background-color: #0f6bbdff; color: #fff; font-size: 32px; font-weight: bold; padding: 15px 40px; border-radius: 8px; letter-spacing: 8px;">
                            ${code}
                        </span>
                    </div>
                    <p style="font-size: 14px; color: #666; margin: 0;">
                        验证码有效期为 <strong>5分钟</strong>，请尽快使用。
                    </p>
                    <p style="font-size: 14px; color: #666; margin: 10px 0 0 0;">
                        如非本人操作，请忽略此邮件。
                    </p>
                </div>
                <div style="text-align: center; padding: 20px 0; color: #999; font-size: 12px;">
                    <p>此邮件由系统自动发送，请勿直接回复。</p>
                </div>
            </div>
        `;
    }
}

module.exports = new EmailService();
