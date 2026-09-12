const fs = require('fs');
const path = require('path');

const imagePath = path.join(__dirname, '../public/icon.png');

function imageToBase64() {
    try {
        const imageBuffer = fs.readFileSync(imagePath);
        const base64 = imageBuffer.toString('base64');
        return `data:image/png;base64,${base64}`;
    } catch (err) {
        console.warn('读取 logo 图标失败，使用纯文本邮件:', err.message);
        return '';
    }
}

module.exports = imageToBase64;
