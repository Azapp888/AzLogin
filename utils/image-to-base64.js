const fs = require('fs');
const path = require('path');

const imagePath = path.join(__dirname, '../public/icon.png');

function imageToBase64() {
    const imageBuffer = fs.readFileSync(imagePath);
    const base64 = imageBuffer.toString('base64');
    const dataUrl = `data:image/png;base64,${base64}`;
    return dataUrl;
}

module.exports = imageToBase64;
