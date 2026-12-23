const nodemailer = require('nodemailer');
const imageToBase64 = require('./image-to-base64');
require('dotenv').config();

/** SMTP 配置:按发件邮箱域名选服务商,SSL 465 端口,可用 SMTP_PORT 覆盖 */
function emailConfig() {
    const user = process.env.SMTP_USER || '';
    const host = user.includes('@163.com') ? 'smtp.163.com' : 'smtp.qq.com';
    const port = parseInt(process.env.SMTP_PORT, 10) || 465;
    return {
        host,
        port,
        secure: port === 465,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    };
}

/** 邮件 HTML 模板(验证码 + logo) */
function emailTemplate(code) {
    const logo = imageToBase64();
    return `
        <div style="max-width: 600px; margin: 0 auto; padding: 20px; font-family: Arial, sans-serif;">
            <div style="text-align: center; padding: 20px 0;">
                <img src="${logo}" alt="Azapp Logo" style="max-width: 200px; height: auto; margin-bottom: 15px;">
            </div>
            <div style="background-color: #f5f5f5; padding: 30px; border-radius: 8px;">
                <p style="font-size: 16px; color: #333; margin: 0 0 20px 0;">您好，</p>
                <p style="font-size: 16px; color: #333; margin: 0 0 20px 0;">您正在使用邮箱验证码登录/注册 Azapp 账号，验证码为：</p>
                <div style="text-align: center; margin: 30px 0;">
                    <span style="display: inline-block; background-color: #0f6bbdff; color: #fff; font-size: 32px; font-weight: bold; padding: 15px 40px; border-radius: 8px; letter-spacing: 8px;">
                        ${code}
                    </span>
                </div>
                <p style="font-size: 14px; color: #666; margin: 0;">验证码有效期为 <strong>5分钟</strong>，请尽快使用。</p>
                <p style="font-size: 14px; color: #666; margin: 10px 0 0 0;">如非本人操作，请忽略此邮件。</p>
            </div>
            <div style="text-align: center; padding: 20px 0; color: #999; font-size: 12px;">
                <p>此邮件由系统自动发送，请勿直接回复。</p>
            </div>
        </div>
    `;
}

/**
 * 发送验证码邮件。
 * 失败时抛出原始错误,由路由层决定返回什么状态码(不能静默成功)。
 */
async function sendVerificationCode(toEmail, code) {
    const transporter = nodemailer.createTransport(emailConfig());
    try {
        await transporter.sendMail({
            from: `"Azapp 账号系统" <${process.env.SMTP_USER}>`,
            to: toEmail,
            subject: '【Azapp 账号验证码】',
            html: emailTemplate(code)
        });
        console.log(`验证码邮件已发送至: ${toEmail}`);
        return true;
    } catch (error) {
        console.error('邮件发送失败:', error.message);
        throw error;
    }
}

module.exports = { sendVerificationCode, emailTemplate, emailConfig };
