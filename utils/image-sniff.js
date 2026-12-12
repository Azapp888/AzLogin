/**
 * 图片类型嗅探(按 magic bytes 判定,不信任扩展名与客户端 Content-Type)
 * 攻击者把 .html 改名成 .png、再伪造 Content-Type: image/png 就能上传同源 HTML,
 * 因此扩展名必须由文件头决定。
 */

const SIGNATURES = [
    { ext: '.png', test: (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a },
    { ext: '.jpg', test: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { ext: '.gif', test: (b) => b.length >= 6 && (b.slice(0, 6).toString('latin1') === 'GIF87a' || b.slice(0, 6).toString('latin1') === 'GIF89a') },
    { ext: '.webp', test: (b) => b.length >= 12 && b.slice(0, 4).toString('latin1') === 'RIFF' && b.slice(8, 12).toString('latin1') === 'WEBP' }
];

/**
 * @param {Buffer} buffer 文件内容
 * @returns {string|null} 形如 '.png' 的扩展名;不是受支持的图片则返回 null
 */
function detectImageExt(buffer) {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 12) return null;
    for (const sig of SIGNATURES) {
        if (sig.test(buffer)) return sig.ext;
    }
    return null;
}

module.exports = { detectImageExt };
