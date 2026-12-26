const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const rateLimit = require('express-rate-limit');
const { execFile } = require('child_process');
const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const TEMPLATE = path.join(__dirname, 'template', 'android');
const WORK = path.join(os.tmpdir(), 'apk-jobs');
const TTL = 30 * 60 * 1000;
const jobs = new Map();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 2 },
});

app.use(express.static(path.join(__dirname, 'public')));
app.use('/api/convert', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 }));

const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) || 'app';

app.post(
  '/api/convert',
  upload.fields([{ name: 'html', maxCount: 1 }, { name: 'icon', maxCount: 1 }]),
  (req, res) => {
    const html = req.files?.html?.[0];
    const icon = req.files?.icon?.[0];
    const name = (req.body.name || '').trim();

    if (!html || !/\.html?$/i.test(html.originalname)) return res.status(400).json({ error: 'invalid_html' });
    if (!name || name.length > 30) return res.status(400).json({ error: 'invalid_name' });
    if (!icon || !['image/png', 'image/jpeg'].includes(icon.mimetype)) return res.status(400).json({ error: 'invalid_icon' });

    const id = crypto.randomUUID();
    jobs.set(id, { status: 'validating', stage: 1, downloadUrl: null, error: null });
    res.status(202).json({ id });
    build(id, { html: html.buffer, icon: icon.buffer, name });
  }
);

const run = (cmd, args, cwd) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { cwd, timeout: 15 * 60 * 1000, maxBuffer: 50 * 1024 * 1024 }, (err, out) =>
      err ? reject(err) : resolve(out)
    )
  );

async function build(id, { html, icon, name }) {
  const job = jobs.get(id);
  const dir = path.join(WORK, id);
  const setStage = (status, stage) => Object.assign(job, { status, stage });

  try {
    setStage('preparing', 2);
    await fs.mkdir(dir, { recursive: true });
    const android = path.join(dir, 'android');
    await fs.cp(TEMPLATE, android, { recursive: true });

    await fs.writeFile(path.join(android, 'app/src/main/assets/public/index.html'), html);

    const label = esc(name);
    const stringsPath = path.join(android, 'app/src/main/res/values/strings.xml');
    let strings = await fs.readFile(stringsPath, 'utf8');
    strings = strings
      .replace(/(<string name="app_name">)[^<]*(<\/string>)/, `$1${label}$2`)
      .replace(/(<string name="title_activity_main">)[^<]*(<\/string>)/, `$1${label}$2`);
    await fs.writeFile(stringsPath, strings);

    const pkg = `com.app.a${slugify(name)}${crypto.randomBytes(3).toString('hex')}`;
    const gradlePath = path.join(android, 'app/build.gradle');
    const gradle = await fs.readFile(gradlePath, 'utf8');
    await fs.writeFile(gradlePath, gradle.replace(/applicationId "[^"]+"/, `applicationId "${pkg}"`));

    const res = path.join(android, 'app/src/main/res');
    await fs.rm(path.join(res, 'mipmap-anydpi-v26'), { recursive: true, force: true });
    const sizes = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
    for (const [density, px] of Object.entries(sizes)) {
      const folder = path.join(res, `mipmap-${density}`);
      await fs.mkdir(folder, { recursive: true });
      const png = await sharp(icon).resize(px, px, { fit: 'cover' }).png().toBuffer();
      await fs.writeFile(path.join(folder, 'ic_launcher.png'), png);
      await fs.writeFile(path.join(folder, 'ic_launcher_round.png'), png);
    }

    setStage('building', 3);
    const gradlew = path.join(android, 'gradlew');
    await fs.chmod(gradlew, 0o755);
    await run(gradlew, ['assembleDebug'], android);
    await fs.copyFile(path.join(android, 'app/build/outputs/apk/debug/app-debug.apk'), path.join(dir, 'app.apk'));

    setStage('ready', 4);
    job.downloadUrl = `/api/download/${id}`;
  } catch (err) {
    console.error('Build failed:', err);
    Object.assign(job, { status: 'error', error: 'build_failed' });
  }

  setTimeout(() => {
    jobs.delete(id);
    fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }, TTL);
}

app.get('/api/status/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  job ? res.json(job) : res.status(404).json({ error: 'not_found' });
});

app.get('/api/download/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || job.status !== 'ready') return res.status(404).json({ error: 'not_ready' });
  res.download(path.join(WORK, req.params.id, 'app.apk'), 'app.apk');
});

app.use((err, req, res, next) => {
  const code = err.code === 'LIMIT_FILE_SIZE' ? 'file_too_large' : 'upload_error';
  res.status(400).json({ error: code });
});

app.listen(PORT, () => console.log(`Server running: http://localhost:${PORT}`));
