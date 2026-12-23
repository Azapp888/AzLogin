const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', 'data');
fs.mkdirSync(DB_PATH, { recursive: true });

// 一次持锁只做内存改动 + 写盘(毫秒级):3 秒未释放只能是异常进程。
const LOCK_TIMEOUT_MS = 8000;
const LOCK_STALE_MS = 3000;
let tmpSeq = 0;

// 进程内缓存,按文件签名(大小+mtime+inode)失效:外部进程改文件后下次访问重载。
// 缓存内容只读,修改必须走 mutate()。
const cache = new Map();
const derivedCache = new Map();

class StoreCorruptError extends Error {}

const fileOf = (name) => path.join(DB_PATH, `${name}.json`);

function signatureOf(name) {
    try {
        const st = fs.statSync(fileOf(name));
        return `${st.size}:${st.mtimeMs}:${st.ino}`;
    } catch (e) {
        if (e.code === 'ENOENT') return 'missing';
        throw e;
    }
}

// 解析失败绝不返回 []:那等于静默清库,下一次写入会覆盖真实数据。
function readData(name) {
    const sig = signatureOf(name);
    const hit = cache.get(name);
    if (hit && hit.sig === sig) return hit.data;

    let data = [];
    if (sig !== 'missing') {
        const text = fs.readFileSync(fileOf(name), 'utf8');
        try {
            data = text.trim() === '' ? [] : JSON.parse(text);
        } catch (e) {
            throw new StoreCorruptError(
                `${name}.json 解析失败(${fileOf(name)}): ${e.message}。文件保持原样未修改,请人工修复或从备份恢复。`
            );
        }
        if (!Array.isArray(data)) throw new StoreCorruptError(`${name}.json 顶层不是数组: ${fileOf(name)}`);
    }
    cache.set(name, { data, sig });
    return data;
}

// 原子写:唯一临时名 → 写入 → fsync → rename(读者看不到半个文件);失败不吞错。
function writeData(name, data) {
    const file = fileOf(name);
    const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.${tmpSeq++}.tmp`;
    try {
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify(data, null, 2), 'utf8');
            fs.fsyncSync(fd); // 数据先落盘,再让 rename 生效
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
    } catch (e) {
        try { fs.unlinkSync(tmp); } catch { /* 临时文件可能没建出来 */ }
        cache.delete(name); // 下一次读取回到磁盘上的真实内容
        throw e;
    }
    // 目录项也尽量落盘(POSIX 需要;Windows 打不开目录,忽略失败)
    try {
        const dfd = fs.openSync(DB_PATH, 'r');
        try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); }
    } catch { /* 平台不支持目录 fsync */ }
    cache.set(name, { data, sig: signatureOf(name) });
    invalidateDerived(name);
}

// 写入后必须清空派生缓存:索引可能是在写之前按旧内容算出的,仅靠文件签名会留下过期索引。
function invalidateDerived(name) {
    const prefix = `${name}\u0000`;
    for (const key of derivedCache.keys()) {
        if (key.startsWith(prefix)) derivedCache.delete(key);
    }
}

function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e.code === 'EPERM';
    }
}

/** 获取集合写锁(跨进程);返回释放函数 */
function acquireLock(name) {
    const lockPath = fileOf(name) + '.lock';
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    for (;;) {
        try {
            const fd = fs.openSync(lockPath, 'wx', 0o600);
            fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
            return () => {
                try { fs.closeSync(fd); } catch { /* 已关闭 */ }
                try { fs.unlinkSync(lockPath); } catch { /* 已被判定为陈旧并删除 */ }
            };
        } catch (e) {
            if (e.code !== 'EEXIST') throw e;
        }
        let stale = false;
        try {
            const st = fs.statSync(lockPath);
            stale = Date.now() - st.mtimeMs > LOCK_STALE_MS || !pidAlive(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid);
        } catch { /* 锁刚被释放,直接重试 */ }
        if (stale) {
            try { fs.unlinkSync(lockPath); } catch { /* 别人先删了 */ }
            continue;
        }
        if (Date.now() > deadline) {
            throw new Error(`等待 ${name}.json 写锁超时(${LOCK_TIMEOUT_MS}ms),可能有进程持锁未释放: ${lockPath}`);
        }
        // 同步小睡:锁竞争是毫秒级,不值得把整条调用链改成异步
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    }
}

// 串行化读-改-写:进程内与进程间的并发写不会交错(不丢写)。
// fn 必须是同步函数(持锁期间不能 await),返回值原样返回。
function mutate(name, fn) {
    const release = acquireLock(name);
    try {
        readData(name); // 持锁后重新读,拿到的是最新落盘内容
        const rows = cache.get(name).data;
        // 深拷贝后再交给 fn:fn 对行做的原地修改不会污染缓存,
        // 异常时缓存保持原样;写回与否按序列化内容比较(引用比较会漏掉原地改字段)。
        const draft = structuredClone(rows);
        const before = JSON.stringify(rows);
        const result = fn(draft);
        if (JSON.stringify(draft) !== before) writeData(name, draft);
        return result;
    } finally {
        release();
    }
}

/** 派生数据(索引、计数器):随集合签名一起失效,build(rows) 的结果被缓存且只读使用 */
function derived(name, tag, build) {
    const rows = readData(name);
    const { sig } = cache.get(name);
    const key = `${name}\u0000${tag}`;
    const hit = derivedCache.get(key);
    if (hit && hit.sig === sig) return hit.value;
    const value = build(rows);
    derivedCache.set(key, { sig, value });
    return value;
}

/** 下一个 ID(集合内最大值 +1);在 mutate 内计算才不会与其他写入者冲突 */
function getNextId(name) {
    return derived(name, 'max-id', rows => rows.reduce((max, row) => Math.max(max, Number(row.id) || 0), 0)) + 1;
}

/** 常用写操作:全部走同一把写锁,因此不会丢写。 */
const collection = (name) => ({
    mutate: (fn) => mutate(name, fn),
    /** 推入一条新记录(id 由集合内最大值 +1 决定) */
    insert(record) {
        return mutate(name, (rows) => {
            const row = { ...record, id: getNextId(name) };
            rows.push(row);
            return row;
        });
    },
    /** 按判定函数删除,返回删除条数 */
    removeWhere(predicate) {
        return mutate(name, (rows) => {
            let removed = 0;
            for (let i = rows.length - 1; i >= 0; i--) {
                if (predicate(rows[i])) {
                    rows.splice(i, 1);
                    removed++;
                }
            }
            return removed;
        });
    },
    // 按字段建索引:单字段 → Map(值 → 首行),字段数组 → Map(值 → 全部命中行)。
    // {lower: true} 只用于账号/邮箱等大小写不敏感字段;token、哈希必须保持原值。
    index(spec, { lower = false } = {}) {
        return derived(name, `index:${lower ? 'ci' : 'cs'}:` + JSON.stringify(spec), (rows) => {
            const out = {};
            for (const [label, fields] of Object.entries(spec)) {
                const names = [].concat(fields);
                const map = new Map();
                for (const row of rows) {
                    for (const field of names) {
                        const raw = row[field];
                        if (raw === undefined || raw === null) continue;
                        const value = lower && typeof raw === 'string' ? raw.toLowerCase() : raw;
                        if (Array.isArray(fields)) {
                            if (!map.has(value)) map.set(value, []);
                            map.get(value).push(row);
                        } else if (!map.has(value)) {
                            map.set(value, row);
                        }
                    }
                }
                out[label] = map;
            }
            return out;
        });
    }
});

const now = () => new Date().toISOString();

module.exports = { DB_PATH, StoreCorruptError, readData, writeData, mutate, collection, derived, getNextId, now };
