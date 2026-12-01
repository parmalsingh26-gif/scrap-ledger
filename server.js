import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { v2 as cloudinary } from 'cloudinary';
import multer from 'multer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load env: .env.local for local dev, system env vars for Render/production
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' }); // fallback for production if needed


// ========== Cloudinary Config ==========
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true
});

// Multer — memory storage (file buffer upload ke liye)
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB max
  fileFilter: (req, file, cb) => {
    const allowed = [
      'application/pdf',
      'image/jpeg', 'image/png', 'image/gif', 'image/webp',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain'
    ];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('File type not allowed'));
    }
  }
});

const app = express();
app.use(cors());
// Basic security headers (zero-dependency)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
// Increase payload limit for backups
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// ========== Lightweight Crypto Auth & Rate Limit ==========
const TOKEN_SECRET = process.env.AUTH_SECRET || process.env.MONGODB_URI || 'scrap-ledger-default-secret-key-v2';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const authAttempts = new Map();

function hashSecret(plain, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifySecret(plain, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, key] = stored.split(':');
  const derived = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), Buffer.from(derived, 'hex'));
}

function signToken(payload) {
  const data = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + TOKEN_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(data).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function attachUser(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const user = verifyToken(authHeader.slice(7).trim());
    if (user) req.user = user;
  }
  next();
}
app.use(attachUser);

// Enforce API auth on protected routes when STRICT_API_AUTH is enabled or token is provided
function requireAuth(req, res, next) {
  if (req.user) return next();
  if (process.env.STRICT_API_AUTH === 'true') {
    return res.status(401).json({ error: 'Authentication required' });
  }
  return next();
}

function rateLimitAuth(req, res, next) {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = authAttempts.get(ip) || { count: 0, resetAt: now + 15 * 60 * 1000 };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + 15 * 60 * 1000;
  }
  entry.count += 1;
  authAttempts.set(ip, entry);
  if (entry.count > 30) {
    return res.status(429).json({ error: 'Too many attempts. Please wait a few minutes.' });
  }
  next();
}

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/scrapyard';

mongoose.connect(MONGODB_URI)
  .then(() => console.log('Connected to MongoDB'))
  .catch(err => console.error('MongoDB connection error:', err));

const CategorySchema = new mongoose.Schema({
  id: { type: Number, unique: true },
  name: String,
  bgColor: String,
  hasRedBand: Boolean
});
const Category = mongoose.model('Category', CategorySchema);

const UnitSchema = new mongoose.Schema({
  id: { type: Number, unique: true },
  name: String
});
const Unit = mongoose.model('Unit', UnitSchema);

const ItemSchema = new mongoose.Schema({
  id: { type: Number, unique: true },
  name: String,
  categoryId: Number,
  hsnCode: String
});
const Item = mongoose.model('Item', ItemSchema);

const FirmMasterSchema = new mongoose.Schema({
  id: { type: Number, unique: true },
  name: String
});
const FirmMaster = mongoose.model('FirmMaster', FirmMasterSchema);

const InwardSchema = new mongoose.Schema({
  id: { type: Number, unique: true },
  itemId: Number,
  quantity: Number,
  unitId: Number,
  date: String,
  lotNumber: String,
  machineType: String,
  coverType: String,
  rcCount: Number,
  fcCount: Number,
  weightPerNos: Number,
  valueMode: String,    // 'weight' | 'nos' | 'volume' | 'manual'
  rate: Number,         // rate per unit (per MT/Kg/Nos/Litre)
  totalValue: Number    // calculated total value
});
const Inward = mongoose.model('InwardEntry', InwardSchema);

const OutwardSchema = new mongoose.Schema({
  id: { type: Number, unique: true },
  itemId: Number,
  lotNumber: String,
  hsnCode: String,
  quantity: Number,
  unitId: Number,
  firmName: String,
  dateLotApplied: String,
  dateSold: String,
  dateDelivered: String,
  weightPerNos: Number,
  rcCount: Number,
  fcCount: Number,
  // ✅ FIX: Multiple partial delivery slots
  deliveries: [{
    date: String,
    quantity: Number,
    isFinal: Boolean,
  }],
  // Outward rate & billing fields
  rate: Number,
  gstRate: Number,
  tcsApplied: Boolean,
  totalAmount: Number,
});
InwardSchema.index({ itemId: 1, date: -1 });
InwardSchema.index({ lotNumber: 1 });
OutwardSchema.index({ itemId: 1, dateDelivered: -1 });
OutwardSchema.index({ lotNumber: 1 });
OutwardSchema.index({ dateSold: -1 });
const Outward = mongoose.model('OutwardEntry', OutwardSchema);

const InventoryBalanceSchema = new mongoose.Schema({
  itemId: { type: Number, unique: true },
  approxBalance: Number,
  unitId: Number
});
const InventoryBalance = mongoose.model('InventoryBalance', InventoryBalanceSchema);

// ========== BVP Scrap Position Models ==========
const BvpScrapEntrySchema = new mongoose.Schema({
  id: { type: String, unique: true },
  session: String,
  date_from: String,
  date_to: String,
  type: String,
  desc: String,
  qty_nos: mongoose.Schema.Types.Mixed,
  qty_sets: mongoose.Schema.Types.Mixed,
  wt_wta: Number,
  wt_tb: Number,
  wt_ms: Number,
  wt_nf: Number,
  wt_other: Number,
  wt_total: Number,
  lot: String,
  party: String,
  rate: Number,
  amount: Number,
  remarks: String
});
BvpScrapEntrySchema.index({ session: 1, date_from: -1 });
BvpScrapEntrySchema.index({ lot: 1 });
const BvpScrapEntry = mongoose.model('BvpScrapEntry', BvpScrapEntrySchema);

const BvpCoachEntrySchema = new mongoose.Schema({
  id: { type: String, unique: true },
  session: String,
  sr: mongoose.Schema.Types.Mixed,
  coach_no: String,
  code: String,
  cat: String,
  age: String,
  cond_by: String,
  tare: mongoose.Schema.Types.Mixed,
  seats: mongoose.Schema.Types.Mixed,
  berths: mongoose.Schema.Types.Mixed,
  cost: mongoose.Schema.Types.Mixed,
  rso: String,
  rso_date: String,
  offer_date: String,
  auc1: String,
  auc2: String,
  sale_order: String,
  sale_date: String,
  purchaser: String,
  del_from: String,
  del_to: String,
  sale_amt: mongoose.Schema.Types.Mixed,
  status: String,
  remarks: String
});
const BvpCoachEntry = mongoose.model('BvpCoachEntry', BvpCoachEntrySchema);

const BvpSurveyEntrySchema = new mongoose.Schema({
  id: { type: String, unique: true },
  session: String,
  lot: String,
  location: String,
  desc: String,
  qty: Number,
  unit: String,
  wt: Number,
  offer_date: String,
  bid: Number,
  purchaser: String,
  status: String,
  category: String,
  remarks: String
});
const BvpSurveyEntry = mongoose.model('BvpSurveyEntry', BvpSurveyEntrySchema);

const BvpMpEntrySchema = new mongoose.Schema({
  id: { type: String, unique: true },
  session: String,
  date: String,
  month: String,
  item: String,
  qty: Number,
  wt: Number,
  location: String,
  cond_by: String,
  lot: String,
  party: String,
  rate: Number,
  amount: Number,
  status: String,
  remarks: String
});
const BvpMpEntry = mongoose.model('BvpMpEntry', BvpMpEntrySchema);

const BvpMonthlyManualEntrySchema = new mongoose.Schema({
  id: { type: String, unique: true },
  session: String,
  month: String,
  ferrous: Number,
  wta: Number,
  nf: Number,
  misc: Number,
  mp_mt: Number,
  rs_f: Number,
  rs_w: Number,
  rs_nf: Number,
  rs_m: Number,
  mp_rs: Number
}, { timestamps: true });
const BvpMonthlyManualEntry = mongoose.model('BvpMonthlyManualEntry', BvpMonthlyManualEntrySchema);

// ========== Atomic Counter, Audit Log, Trash & Auth Config ==========
const CounterSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 }
});
const Counter = mongoose.model('Counter', CounterSchema);

const AuditLogSchema = new mongoose.Schema({
  action: { type: String, required: true }, // CREATE | UPDATE | DELETE | RESTORE | BACKUP | LOCK
  collection: { type: String, required: true },
  recordId: { type: String },
  user: { type: String, default: 'admin' },
  summary: { type: String },
  before: { type: mongoose.Schema.Types.Mixed },
  after: { type: mongoose.Schema.Types.Mixed },
  timestamp: { type: Date, default: Date.now }
});
AuditLogSchema.index({ timestamp: -1 });
const AuditLog = mongoose.model('AuditLog', AuditLogSchema);

const TrashItemSchema = new mongoose.Schema({
  collection: { type: String, required: true },
  recordId: { type: String, required: true },
  label: { type: String },
  data: { type: mongoose.Schema.Types.Mixed, required: true },
  deletedBy: { type: String, default: 'admin' },
  deletedAt: { type: Date, default: Date.now }
});
TrashItemSchema.index({ deletedAt: -1 });
const TrashItem = mongoose.model('TrashItem', TrashItemSchema);

const AppAuthConfigSchema = new mongoose.Schema({
  _id: { type: String, default: 'singleton' },
  username: { type: String, default: 'admin' },
  passwordHash: { type: String, required: true },
  adminPinHash: { type: String, required: true },
  notebookPinHash: { type: String, required: true },
  updatedAt: { type: Date, default: Date.now }
});
const AppAuthConfig = mongoose.model('AppAuthConfig', AppAuthConfigSchema);

async function getOrInitAuthConfig() {
  let cfg = await AppAuthConfig.findById('singleton');
  if (!cfg) {
    cfg = await AppAuthConfig.create({
      _id: 'singleton',
      username: 'admin',
      passwordHash: hashSecret(process.env.DEFAULT_APP_PASSWORD || 'admin123'),
      adminPinHash: hashSecret(process.env.DEFAULT_ADMIN_PIN || '1234'),
      notebookPinHash: hashSecret(process.env.DEFAULT_NOTEBOOK_PIN || '1232'),
    });
  }
  return cfg;
}

async function logAudit(entry) {
  try {
    await AuditLog.create(entry);
  } catch (err) {
    console.warn('AuditLog write warning:', err.message);
  }
}

async function getNextId(model) {
  const key = model.modelName;
  const existingCounter = await Counter.findById(key);
  if (!existingCounter) {
    const last = await model.findOne().sort('-id');
    const base = last && typeof last.id === 'number' ? last.id : 0;
    try {
      await Counter.create({ _id: key, seq: base });
    } catch {
      // race on creation: safe to ignore and increment below
    }
  }
  const counter = await Counter.findOneAndUpdate(
    { _id: key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return counter.seq;
}

function buildUpdateOps(body) {
  const $set = {};
  const $unset = {};
  for (const [k, v] of Object.entries(body || {})) {
    if (k === '_id' || k === '__v') continue;
    if (v === null) {
      $unset[k] = '';
    } else {
      $set[k] = v;
    }
  }
  const ops = {};
  if (Object.keys($set).length) ops.$set = $set;
  if (Object.keys($unset).length) ops.$unset = $unset;
  return ops;
}

function makeApi(model) {
  const router = express.Router();
  const colName = model.modelName;
  router.get('/', async (req, res) => {
    try {
      res.json(await model.find({}, '-_id -__v').sort('id'));
    } catch (err) {
      console.error('GET error:', err);
      res.status(500).json({ error: 'Failed to fetch records' });
    }
  });
  router.post('/', requireAuth, async (req, res) => {
    try {
      const data = { ...req.body };
      if (model !== InventoryBalance && !data.id) {
        data.id = await getNextId(model);
      } else if (typeof data.id === 'number' && model !== InventoryBalance) {
        // Keep atomic counter in sync if explicit numeric id was provided
        await Counter.findOneAndUpdate(
          { _id: colName },
          { $max: { seq: data.id } },
          { upsert: true }
        ).catch(() => {});
      }
      const doc = new model(data);
      await doc.save();
      
      const ret = doc.toObject();
      delete ret._id;
      delete ret.__v;

      logAudit({
        action: 'CREATE',
        collection: colName,
        recordId: String(ret.id ?? ret.itemId ?? ''),
        user: req.user?.username || 'admin',
        summary: `Created ${colName} #${ret.id ?? ret.itemId ?? ''}`,
        after: ret
      });
      
      res.json(ret);
    } catch (err) {
      console.error('POST error:', err);
      res.status(500).json({ error: 'Failed to create record' });
    }
  });
  router.put('/:id', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (Number.isNaN(id)) return res.status(400).json({ error: 'Invalid numeric id' });
      const filter = model === InventoryBalance ? { itemId: id } : { id };
      const before = await model.findOne(filter, '-_id -__v').lean();
      const updateOps = buildUpdateOps(req.body);
      const updated = await model.findOneAndUpdate(filter, Object.keys(updateOps).length ? updateOps : req.body, { upsert: true, new: true });

      logAudit({
        action: 'UPDATE',
        collection: colName,
        recordId: String(id),
        user: req.user?.username || 'admin',
        summary: `Updated ${colName} #${id}`,
        before,
        after: updated ? (() => { const o = updated.toObject(); delete o._id; delete o.__v; return o; })() : req.body
      });
      res.json({ success: true });
    } catch (err) {
      console.error('PUT error:', err);
      res.status(500).json({ error: 'Failed to update record' });
    }
  });
  router.delete('/:id', requireAuth, async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (Number.isNaN(id)) return res.status(400).json({ error: 'Invalid numeric id' });
      const filter = model === InventoryBalance ? { itemId: id } : { id };
      const existing = await model.findOne(filter, '-_id -__v').lean();
      if (existing) {
        await TrashItem.create({
          collection: colName,
          recordId: String(id),
          label: existing.name || existing.lotNumber || `${colName} #${id}`,
          data: existing,
          deletedBy: req.user?.username || 'admin'
        }).catch(() => {});
      }
      await model.findOneAndDelete(filter);
      logAudit({
        action: 'DELETE',
        collection: colName,
        recordId: String(id),
        user: req.user?.username || 'admin',
        summary: `Deleted ${colName} #${id}`,
        before: existing
      });
      res.json({ success: true });
    } catch (err) {
      console.error('DELETE error:', err);
      res.status(500).json({ error: 'Failed to delete record' });
    }
  });
  return router;
}

// ========== Auth API Routes ==========
app.post('/api/auth/login', rateLimitAuth, async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
    const cfg = await getOrInitAuthConfig();
    if (username === cfg.username && verifySecret(password, cfg.passwordHash)) {
      const token = signToken({ username: cfg.username, role: 'admin' });
      return res.json({ success: true, token, username: cfg.username, role: 'admin' });
    }
    return res.status(401).json({ error: 'Invalid credentials' });
  } catch (err) {
    console.error('Auth login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

app.post('/api/auth/verify-pin', rateLimitAuth, async (req, res) => {
  try {
    const { type = 'admin', pin } = req.body || {};
    if (!pin) return res.status(400).json({ error: 'PIN required' });
    const cfg = await getOrInitAuthConfig();
    const hash = type === 'notebook' ? cfg.notebookPinHash : cfg.adminPinHash;
    const valid = verifySecret(pin, hash);
    if (!valid) return res.status(401).json({ success: false, error: 'Incorrect PIN' });
    return res.json({ success: true });
  } catch (err) {
    console.error('Verify PIN error:', err);
    res.status(500).json({ error: 'Verification failed' });
  }
});

app.post('/api/auth/change-password', requireAuth, rateLimitAuth, async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body || {};
    if (!oldPassword || !newPassword || newPassword.length < 4) {
      return res.status(400).json({ error: 'Valid old and new password (min 4 chars) required' });
    }
    const cfg = await getOrInitAuthConfig();
    if (!verifySecret(oldPassword, cfg.passwordHash)) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }
    cfg.passwordHash = hashSecret(newPassword);
    cfg.updatedAt = new Date();
    await cfg.save();
    logAudit({ action: 'UPDATE', collection: 'AppAuthConfig', recordId: 'password', user: req.user?.username || 'admin', summary: 'Changed login password' });
    return res.json({ success: true });
  } catch (err) {
    console.error('Change password error:', err);
    res.status(500).json({ error: 'Failed to change password' });
  }
});

app.post('/api/auth/change-pin', requireAuth, rateLimitAuth, async (req, res) => {
  try {
    const { type = 'admin', oldPin, newPin } = req.body || {};
    if (!oldPin || !newPin || String(newPin).length !== 4) {
      return res.status(400).json({ error: 'Valid 4-digit old and new PIN required' });
    }
    const cfg = await getOrInitAuthConfig();
    const field = type === 'notebook' ? 'notebookPinHash' : 'adminPinHash';
    if (!verifySecret(oldPin, cfg[field])) {
      return res.status(401).json({ error: 'Current PIN is incorrect' });
    }
    cfg[field] = hashSecret(newPin);
    cfg.updatedAt = new Date();
    await cfg.save();
    logAudit({ action: 'UPDATE', collection: 'AppAuthConfig', recordId: type + 'Pin', user: req.user?.username || 'admin', summary: `Changed ${type} PIN` });
    return res.json({ success: true });
  } catch (err) {
    console.error('Change PIN error:', err);
    res.status(500).json({ error: 'Failed to change PIN' });
  }
});

app.use('/api/categories', makeApi(Category));
app.use('/api/units', makeApi(Unit));
app.use('/api/items', makeApi(Item));
app.use('/api/firmMasters', makeApi(FirmMaster));
app.use('/api/inwardEntries', makeApi(Inward));
app.use('/api/outwardEntries', makeApi(Outward));
app.use('/api/inventoryBalances', makeApi(InventoryBalance));

// ========== BVP Scrap Position API Routes ==========
function makeBvpApi(model) {
  const router = express.Router();
  router.get('/', async (req, res) => {
    try {
      res.json(await model.find({}, '-_id -__v'));
    } catch (err) {
      console.error('BVP GET error:', err);
      res.status(500).json({ error: 'Failed to fetch records' });
    }
  });
  router.post('/', async (req, res) => {
    try {
      const data = req.body;
      if (!data.id) {
        return res.status(400).json({ error: 'id is required' });
      }
      const record = await model.findOneAndUpdate(
        { id: data.id },
        data,
        { new: true, upsert: true }
      );
      const ret = record.toObject();
      delete ret._id;
      delete ret.__v;
      res.json(ret);
    } catch (err) {
      console.error('BVP POST error:', err);
      res.status(500).json({ error: 'Failed to create/update record' });
    }
  });
  router.delete('/:id', async (req, res) => {
    try {
      await model.findOneAndDelete({ id: req.params.id });
      res.json({ success: true });
    } catch (err) {
      console.error('BVP DELETE error:', err);
      res.status(500).json({ error: 'Failed to delete record' });
    }
  });
  return router;
}

app.use('/api/bvpScrapEntries', makeBvpApi(BvpScrapEntry));
app.use('/api/bvpCoachEntries', makeBvpApi(BvpCoachEntry));
app.use('/api/bvpSurveyEntries', makeBvpApi(BvpSurveyEntry));
app.use('/api/bvpMpEntries', makeBvpApi(BvpMpEntry));
app.use('/api/bvpMonthlyManualEntries', makeBvpApi(BvpMonthlyManualEntry));

// ✅ FIX: BvpMonthlyManualEntry dedicated PUT (update by id)
app.put('/api/bvpMonthlyManualEntries/:id', async (req, res) => {
  try {
    const record = await BvpMonthlyManualEntry.findOneAndUpdate(
      { id: req.params.id },
      { $set: { ...req.body, updatedAt: Date.now() } },
      { new: true, upsert: true }
    );
    const ret = record.toObject();
    delete ret._id; delete ret.__v;
    res.json(ret);
  } catch (err) {
    console.error('BvpMonthlyManual PUT error:', err);
    res.status(500).json({ error: 'Failed to update entry' });
  }
});

// ✅ FIX: BvpCoachEntry dedicated PUT (update by id)
app.put('/api/bvpCoachEntries/:id', async (req, res) => {
  try {
    const record = await BvpCoachEntry.findOneAndUpdate(
      { id: req.params.id },
      { $set: { ...req.body, updatedAt: Date.now() } },
      { new: true, upsert: true }
    );
    if (!record) return res.status(404).json({ error: 'Entry not found' });
    const ret = record.toObject();
    delete ret._id; delete ret.__v;
    res.json(ret);
  } catch (err) {
    console.error('BvpCoach PUT error:', err);
    res.status(500).json({ error: 'Failed to update coach entry' });
  }
});

// ✅ Health check endpoint (ultra-lightweight — no DB call)
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', ts: Date.now() });
});

// ========== BVP Batch Import (Replace by session) ==========
app.post('/api/bvp/batch-import', async (req, res) => {
  try {
    const {
      lot_wise_entries = [],
      monthly_summary_entries = [],
      replace_sessions = []   // sessions whose old data should be replaced
    } = req.body;

    let lotCount = 0, monthCount = 0;

    // Replace logic: delete old entries for specified sessions
    if (replace_sessions.length > 0) {
      for (const sess of replace_sessions) {
        // Only delete non-seed entries for lot-wise
        await BvpScrapEntry.deleteMany({ session: sess, id: { $not: /^s_/ } });
        await BvpMonthlyManualEntry.deleteMany({ session: sess });
      }
    }

    // Bulk upsert lot-wise entries
    if (lot_wise_entries.length > 0) {
      const ops = lot_wise_entries.map(entry => ({
        updateOne: {
          filter: { id: entry.id },
          update: { $set: { ...entry, updatedAt: Date.now() } },
          upsert: true
        }
      }));
      await BvpScrapEntry.bulkWrite(ops, { ordered: false });
      lotCount = lot_wise_entries.length;
    }

    // Bulk upsert monthly summary entries
    if (monthly_summary_entries.length > 0) {
      const ops2 = monthly_summary_entries.map(entry => ({
        updateOne: {
          filter: { id: entry.id },
          update: { $set: { ...entry, updatedAt: Date.now() } },
          upsert: true
        }
      }));
      await BvpMonthlyManualEntry.bulkWrite(ops2, { ordered: false });
      monthCount = monthly_summary_entries.length;
    }

    res.json({ success: true, lotCount, monthCount });
  } catch (err) {
    console.error('Batch import error:', err);
    res.status(500).json({ error: 'Batch import failed', details: String(err) });
  }
});

// ========== BVP Delete by Session (Batch Delete) ==========
app.delete('/api/bvp/session/:session', async (req, res) => {
  try {
    const sess = req.params.session;
    // Delete non-seed entries only
    const scrapResult = await BvpScrapEntry.deleteMany({ session: sess, id: { $not: /^s_/ } });
    const monthResult = await BvpMonthlyManualEntry.deleteMany({ session: sess });
    res.json({ success: true, scrapDeleted: scrapResult.deletedCount, monthDeleted: monthResult.deletedCount });
  } catch (err) {
    console.error('Session delete error:', err);
    res.status(500).json({ error: 'Failed to delete session data', details: String(err) });
  }
});

// ========== BVP Update (PUT) for Scrap Entry ==========
app.put('/api/bvpScrapEntries/:id', async (req, res) => {
  try {
    const record = await BvpScrapEntry.findOneAndUpdate(
      { id: req.params.id },
      { $set: { ...req.body, updatedAt: Date.now() } },
      { new: true }
    );
    if (!record) return res.status(404).json({ error: 'Entry not found' });
    const ret = record.toObject();
    delete ret._id; delete ret.__v;
    res.json(ret);
  } catch (err) {
    console.error('Scrap entry update error:', err);
    res.status(500).json({ error: 'Failed to update entry' });
  }
});

// ========== BVP Scrap Entry Batch Metadata (for batch manager) ==========
app.get('/api/bvp/batches', async (req, res) => {
  try {
    // Group scrap entries by session + batch_tag
    const pipeline = [
      { $match: { id: { $not: /^s_/ } } }, // exclude seed entries
      {
        $group: {
          _id: { session: '$session', batch_tag: { $ifNull: ['$batch_tag', '$session'] } },
          count: { $sum: 1 },
          totalWt: { $sum: { $ifNull: ['$wt_total', 0] } },
          totalAmt: { $sum: { $ifNull: ['$amount', 0] } },
          uploadedAt: { $max: '$updatedAt' }
        }
      },
      { $sort: { '_id.session': -1, 'uploadedAt': -1 } }
    ];
    const batches = await BvpScrapEntry.aggregate(pipeline);

    // Also get monthly summary entries grouped by session
    const monthPipeline = [
      { $group: { _id: '$session', count: { $sum: 1 }, uploadedAt: { $max: '$updatedAt' } } },
      { $sort: { '_id': -1 } }
    ];
    const monthBatches = await BvpMonthlyManualEntry.aggregate(monthPipeline);

    res.json({ scrapBatches: batches, monthBatches });
  } catch (err) {
    console.error('Batches fetch error:', err);
    res.status(500).json({ error: 'Failed to fetch batches' });
  }
});

// BVP Seed Data Endpoint
app.post('/api/bvp/init', async (req, res) => {
  const scrapCount = await BvpScrapEntry.countDocuments();
  const coachCount = await BvpCoachEntry.countDocuments();
  const surveyCount = await BvpSurveyEntry.countDocuments();

  const SEED_SCRAP = [
    {id:'s_2526_apr',session:'2025-26',date_from:'2025-04-01',date_to:'2025-04-30',type:'MS Ferrous',desc:'April 2025 MS Ferrous consolidated',qty_nos:'',qty_sets:'',wt_wta:41.75,wt_tb:0,wt_ms:261,wt_nf:0,wt_other:10,wt_total:312.75,lot:'APR2526-F',party:'Various',rate:0,amount:16680327,remarks:'Historical seed'},
    {id:'s_2526_may',session:'2025-26',date_from:'2025-05-01',date_to:'2025-05-31',type:'WTA',desc:'May 2025 consolidated',qty_nos:'',qty_sets:'',wt_wta:207.96,wt_tb:0,wt_ms:6,wt_nf:0,wt_other:20,wt_total:233.96,lot:'MAY2526',party:'Various',rate:0,amount:6293332,remarks:'Historical seed'},
    {id:'s_2526_jun',session:'2025-26',date_from:'2025-06-01',date_to:'2025-06-30',type:'MS Ferrous',desc:'June 2025 consolidated',qty_nos:'',qty_sets:'',wt_wta:166.22,wt_tb:0,wt_ms:233.315,wt_nf:3.52,wt_other:0,wt_total:403.055,lot:'JUN2526',party:'Various',rate:0,amount:13570297,remarks:'Historical seed'},
    {id:'s_2526_jul',session:'2025-26',date_from:'2025-07-01',date_to:'2025-07-31',type:'MS Ferrous',desc:'July 2025 consolidated',qty_nos:'',qty_sets:'',wt_wta:122.17,wt_tb:0,wt_ms:235,wt_nf:91.811,wt_other:0,wt_total:448.981,lot:'JUL2526',party:'Various',rate:0,amount:24350168,remarks:'Historical seed'},
    {id:'s_2526_aug',session:'2025-26',date_from:'2025-08-01',date_to:'2025-08-31',type:'MS Ferrous',desc:'August 2025 consolidated',qty_nos:'',qty_sets:'',wt_wta:164.45,wt_tb:0,wt_ms:117.6,wt_nf:0,wt_other:5,wt_total:287.05,lot:'AUG2526',party:'Various',rate:0,amount:9253761,remarks:'Historical seed'},
    {id:'s_2526_sep',session:'2025-26',date_from:'2025-09-01',date_to:'2025-09-30',type:'MS Ferrous',desc:'September 2025 consolidated',qty_nos:'',qty_sets:'',wt_wta:84.36,wt_tb:0,wt_ms:398.2,wt_nf:83.862,wt_other:114.7,wt_total:681.122,lot:'SEP2526',party:'Various',rate:0,amount:25554044,remarks:'Historical seed'},
    {id:'s_2526_oct',session:'2025-26',date_from:'2025-10-01',date_to:'2025-10-31',type:'MS Ferrous',desc:'October 2025 consolidated',qty_nos:'',qty_sets:'',wt_wta:84.17,wt_tb:0,wt_ms:182.818,wt_nf:0,wt_other:0,wt_total:266.988,lot:'OCT2526',party:'Various',rate:0,amount:11606358,remarks:'Historical seed'},
    {id:'s_2526_nov',session:'2025-26',date_from:'2025-11-01',date_to:'2025-11-30',type:'MS Ferrous',desc:'November 2025 consolidated',qty_nos:'',qty_sets:'',wt_wta:81.13,wt_tb:0,wt_ms:472,wt_nf:0,wt_other:195,wt_total:748.13,lot:'NOV2526',party:'Various',rate:0,amount:15120715,remarks:'Historical seed'},
    {id:'s_2526_dec',session:'2025-26',date_from:'2025-12-01',date_to:'2025-12-31',type:'MS Ferrous',desc:'December 2025 consolidated',qty_nos:'',qty_sets:'',wt_wta:208.11,wt_tb:0,wt_ms:333,wt_nf:13.238,wt_other:0,wt_total:554.348,lot:'DEC2526',party:'Various',rate:0,amount:17990253,remarks:'Historical seed'},
    {id:'s_2526_jan',session:'2025-26',date_from:'2026-01-01',date_to:'2026-01-31',type:'MS Ferrous',desc:'January 2026 consolidated',qty_nos:'',qty_sets:'',wt_wta:162.95,wt_tb:0,wt_ms:43.673,wt_nf:8.482,wt_other:37.16,wt_total:252.265,lot:'JAN2526',party:'Various',rate:0,amount:9259573,remarks:'Historical seed'},
    {id:'s_2526_feb',session:'2025-26',date_from:'2026-02-01',date_to:'2026-02-28',type:'MS Ferrous',desc:'February 2026 consolidated',qty_nos:'',qty_sets:'',wt_wta:166.285,wt_tb:0,wt_ms:441,wt_nf:120,wt_other:20,wt_total:747.285,lot:'FEB2526',party:'Various',rate:0,amount:33015856,remarks:'Historical seed'},
    {id:'s_2526_mar',session:'2025-26',date_from:'2026-03-01',date_to:'2026-03-31',type:'MS Ferrous',desc:'March 2026 consolidated',qty_nos:'',qty_sets:'',wt_wta:118.79,wt_tb:0,wt_ms:14.2,wt_nf:0,wt_other:5,wt_total:137.99,lot:'MAR2526',party:'Various',rate:0,amount:3886850,remarks:'Historical seed'},
    {id:'s_2425_apr',session:'2024-25',date_from:'2024-04-01',date_to:'2024-04-30',type:'MS Ferrous',desc:'April 2024 consolidated',qty_nos:'',qty_sets:'',wt_wta:80.44,wt_tb:0,wt_ms:249,wt_nf:5.74,wt_other:19,wt_total:354.18,lot:'APR2425',party:'Various',rate:0,amount:11379101,remarks:'Historical seed'},
    {id:'s_2425_may',session:'2024-25',date_from:'2024-05-01',date_to:'2024-05-31',type:'MS Ferrous',desc:'May 2024',qty_nos:'',qty_sets:'',wt_wta:123.15,wt_tb:0,wt_ms:94.625,wt_nf:0,wt_other:0,wt_total:217.775,lot:'MAY2425',party:'Various',rate:0,amount:7128027,remarks:'Historical seed'},
    {id:'s_2425_jun',session:'2024-25',date_from:'2024-06-01',date_to:'2024-06-30',type:'MS Ferrous',desc:'June 2024',qty_nos:'',qty_sets:'',wt_wta:82.285,wt_tb:0,wt_ms:238.345,wt_nf:60.786,wt_other:0,wt_total:381.416,lot:'JUN2425',party:'Various',rate:0,amount:18281418,remarks:'Historical seed'},
    {id:'s_2425_rest',session:'2024-25',date_from:'2024-07-01',date_to:'2025-03-31',type:'MS Ferrous',desc:'Jul-Mar 2024-25 consolidated',qty_nos:'',qty_sets:'',wt_wta:1005.675,wt_tb:0,wt_ms:895.965,wt_nf:259.399,wt_other:268.3,wt_total:2429.816,lot:'REST2425',party:'Various',rate:0,amount:91572745,remarks:'Historical seed'},
    {id:'s_2324_all',session:'2023-24',date_from:'2023-04-01',date_to:'2024-03-31',type:'MS Ferrous',desc:'2023-24 full year consolidated',qty_nos:'',qty_sets:'',wt_wta:996.725,wt_tb:0,wt_ms:1978.697,wt_nf:393.487,wt_other:653.463,wt_total:4022.372,lot:'FY2324',party:'Various',rate:0,amount:152450443,remarks:'Historical seed'},
  ];
  const SEED_COACH = [
    {id:'c_2526_1',session:'2025-26',sr:1,coach_no:'942370',code:'WGSCN',cat:'PCV',age:'OVERAGED',cond_by:'CWM-BVP',rso:'M.100/2/RSO/2025-26',rso_date:'2025-04-01',offer_date:'',auc1:'',auc2:'',sale_order:'',sale_date:'',purchaser:'',del_from:'',del_to:'',sale_amt:'',status:'SOLD',remarks:''},
    {id:'c_2526_tot',session:'2025-26',sr:'AGG',coach_no:'(63 total)',code:'Various',cat:'PCV',age:'Mixed',cond_by:'Various',rso:'Multiple',rso_date:'',offer_date:'',auc1:'',auc2:'',sale_order:'',sale_date:'',purchaser:'Various',del_from:'',del_to:'',sale_amt:'',status:'SOLD',remarks:'2025-26: 40 PCV + 23 OCV = 63 total. Seed data.'},
    {id:'c_2425_tot',session:'2024-25',sr:'AGG',coach_no:'(91 total)',code:'Various',cat:'PCV',age:'Mixed',cond_by:'Various',rso:'Multiple',rso_date:'',offer_date:'',auc1:'',auc2:'',sale_order:'',sale_date:'',purchaser:'Various',del_from:'',del_to:'',sale_amt:'',status:'SOLD',remarks:'2024-25: 80 PCV + 11 OCV = 91 total. Seed data.'},
    {id:'c_2324_tot',session:'2023-24',sr:'AGG',coach_no:'(40 total)',code:'Various',cat:'PCV',age:'Mixed',cond_by:'Various',rso:'Multiple',rso_date:'',offer_date:'',auc1:'',auc2:'',sale_order:'',sale_date:'',purchaser:'Various',del_from:'',del_to:'',sale_amt:'',status:'SOLD',remarks:'2023-24: 27 PCV + 13 OCV = 40 total. Seed data.'},
  ];
  const SEED_SURVEY = [
    {id:'sv_1',session:'2024-25',lot:'25.24.12.66',location:'BVP MG Workshop',desc:'Cond. Wooden Scrap',qty:25,unit:'MT',wt:25,offer_date:'2024-12-02',bid:0,purchaser:'',status:'SOLD OUT',category:'Wooden',remarks:'SOLD OUT, RE AUCTION'},
    {id:'sv_2',session:'2024-25',lot:'25.24.12.77',location:'MG W/S Open Area',desc:'Mix Hetro Scrap Junk Kachara',qty:150,unit:'MT',wt:150,offer_date:'2024-12-02',bid:0,purchaser:'',status:'SOLD OUT',category:'Mix/Junk',remarks:'SOLD OUT'},
    {id:'sv_3',session:'2024-25',lot:'25.24.12.78',location:'MG W/S Open Area Near Coach lowering shed',desc:'Mix Hetro Scrap Junk Kachara',qty:100,unit:'MT',wt:100,offer_date:'2024-12-02',bid:0,purchaser:'',status:'SOLD OUT',category:'Mix/Junk',remarks:'SOLD OUT'},
    {id:'sv_4',session:'2025-26',lot:'25.25.04.07',location:'BVP BG W/S Near Incinerator',desc:'Scrap Melting - MS items nut bolt pin',qty:50,unit:'MT',wt:50,offer_date:'2025-04-16',bid:0,purchaser:'',status:'SOLD OUT',category:'MS Ferrous',remarks:'SOLD OUT'},
    {id:'sv_5',session:'2025-26',lot:'25.25.04.12',location:'BG Workshop Near new rehab shop',desc:'Condemn LHB Parts - control arm, coupler, brake disc',qty:18,unit:'MT',wt:18,offer_date:'2025-04-16',bid:0,purchaser:'',status:'SOLD OUT',category:'MS Ferrous',remarks:'SOLD OUT'},
    {id:'sv_6',session:'2025-26',lot:'25.25.05.25',location:'MG Workshop Near Coach Lowering Shed',desc:'Condemn unserviceable seat berth ICF/LHB AC/Non-AC',qty:10,unit:'MT',wt:10,offer_date:'2025-05-08',bid:0,purchaser:'',status:'UNDER AUCTION',category:'Mix/Junk',remarks:'UNDER AUCTION'},
    {id:'sv_7',session:'2025-26',lot:'25.25.05.26',location:'BVP MG Workshop/RB Section',desc:'Cond. Sunmica lavatory door',qty:7,unit:'MT',wt:7,offer_date:'2025-05-08',bid:0,purchaser:'',status:'UNDER AUCTION',category:'Mix/Junk',remarks:'UNDER AUCTION'},
    {id:'sv_8',session:'2025-26',lot:'25.25.07.28',location:'CUG Section Store BG W/S',desc:'Wearing Piece of ICF coach - Bronze',qty:900,unit:'Kg',wt:0.9,offer_date:'2025-07-12',bid:0,purchaser:'',status:'SOLD OUT',category:'Non-Ferrous',remarks:'SOLD OUT'},
    {id:'sv_9',session:'2025-26',lot:'25.25.07.29',location:'BG W/S Near TL fitting section',desc:'Condemn Brushless Alternator 4.5 kW',qty:10.5,unit:'MT',wt:10.5,offer_date:'2025-07-12',bid:0,purchaser:'',status:'SOLD OUT',category:'Non-Ferrous',remarks:'SOLD OUT'},
    {id:'sv_10',session:'2025-26',lot:'25.25.07.33',location:'Near MS JUNK LOT area',desc:'Condemn unserviceable MS items - Bogie Frame, Head Stock',qty:100,unit:'MT',wt:100,offer_date:'2025-07-12',bid:0,purchaser:'',status:'SOLD OUT',category:'MS Ferrous',remarks:'SOLD OUT'},
    {id:'sv_11',session:'2025-26',lot:'25.25.07.35',location:'BVP BG Workshop near Big Water Tank',desc:'MS Mix Scrap - Protective Tube, Dash Pot, Sole Bar',qty:150,unit:'MT',wt:150,offer_date:'2025-07-12',bid:0,purchaser:'',status:'UNDER AUCTION',category:'MS Ferrous',remarks:'UNDER AUCTION'},
    {id:'sv_12',session:'2025-26',lot:'25.25.08.41',location:'BVP BG Workshop Near New Battery Section',desc:'Condemn VRLA Battery 6V/120AH - 2700 No.',qty:66.15,unit:'MT',wt:66.15,offer_date:'2025-08-19',bid:0,purchaser:'',status:'UNDER AUCTION',category:'Battery',remarks:'UNDER AUCTION'},
    {id:'sv_13',session:'2025-26',lot:'25.25.08.53',location:'BG Workshop',desc:'Cond. Mix MS scrap',qty:120,unit:'MT',wt:120,offer_date:'2025-08-28',bid:0,purchaser:'',status:'UNDER AUCTION',category:'MS Ferrous',remarks:'UNDER AUCTION'},
  ];

  try {
    if (scrapCount === 0) await BvpScrapEntry.insertMany(SEED_SCRAP, { ordered: false }).catch(e => console.log('Scrap seed dup skip'));
    if (coachCount === 0) await BvpCoachEntry.insertMany(SEED_COACH, { ordered: false }).catch(e => console.log('Coach seed dup skip'));
    if (surveyCount === 0) await BvpSurveyEntry.insertMany(SEED_SURVEY, { ordered: false }).catch(e => console.log('Survey seed dup skip'));
  } catch (err) {
    console.error('Seed error:', err);
  }
  res.json({ success: true });
});

app.delete('/api/custom/inventoryBalancesByItem/:itemId', async (req, res) => {
  await InventoryBalance.deleteMany({ itemId: Number(req.params.itemId) });
  res.json({ success: true });
});

app.post('/api/init', async (req, res) => {
  const cats = await Category.countDocuments();
  if (cats === 0) {
    const baseCats = [
      { id: 1, name: 'Metallic ferrous scrap', bgColor: 'bg-blue-900', hasRedBand: true },
      { id: 2, name: 'Metallic Non-ferrous scrap', bgColor: 'bg-orange-500', hasRedBand: true },
      { id: 3, name: 'Hazardous Waste scrap', bgColor: 'bg-zinc-900', hasRedBand: true },
      { id: 4, name: 'Low value Non-Biodegradable scrap', bgColor: 'bg-yellow-400', hasRedBand: true },
      { id: 5, name: 'Low value Biodegradable scrap', bgColor: 'bg-green-600', hasRedBand: true },
      { id: 6, name: 'Glass scrap', bgColor: 'bg-gray-500', hasRedBand: true },
      { id: 7, name: 'Zero value scrap', bgColor: 'bg-amber-800', hasRedBand: true }
    ];
    await Category.insertMany(baseCats);

    const baseUnits = [
      { id: 1, name: 'MT' }, { id: 2, name: 'Kg' }, { id: 3, name: 'Nos' }, { id: 4, name: 'Trolley' }
    ];
    await Unit.insertMany(baseUnits);

    const initialItems = [
      { id: 1, name: 'Alternator', categoryId: 1 },
      { id: 2, name: 'Bogie Frame', categoryId: 1 },
      { id: 3, name: 'Brake Beam', categoryId: 1 },
      { id: 4, name: 'Wheel Axle', categoryId: 1 },
      { id: 5, name: 'MS Cutting', categoryId: 1 },
      { id: 6, name: 'MS Heavy', categoryId: 1 },
      { id: 7, name: 'Transformer', categoryId: 1 },
      { id: 8, name: 'Buffer Plunger Assembly', categoryId: 1 },
      { id: 9, name: 'CTRB', categoryId: 1 },
      { id: 10, name: 'Bearing', categoryId: 1 },
      { id: 11, name: 'Bio Toilet Tank', categoryId: 1 },
      { id: 12, name: 'Aluminium', categoryId: 2 },
      { id: 13, name: 'Aluminium Covers', categoryId: 2 },
      { id: 14, name: 'Aluminium Water Tank', categoryId: 2 },
      { id: 15, name: 'Wearing Piece (Bronze)', categoryId: 2 },
      { id: 16, name: 'Copper', categoryId: 2 },
      { id: 17, name: '2V / 120AH Battery', categoryId: 2 },
      { id: 18, name: '2V / 1100AH Battery', categoryId: 2 },
      { id: 19, name: '6V / 120AH LMLA Battery', categoryId: 2 },
      { id: 20, name: '6V / 120AH VRLA Battery', categoryId: 2 },
      { id: 21, name: 'Emergency Light Battery', categoryId: 2 },
      { id: 22, name: 'Oil', categoryId: 3 },
      { id: 23, name: 'Grease', categoryId: 3 },
      { id: 24, name: 'Fibre Window', categoryId: 4 },
      { id: 25, name: 'PVC-Rexine', categoryId: 4 },
      { id: 26, name: 'Rubber', categoryId: 4 },
      { id: 27, name: 'V-Belt', categoryId: 4 },
      { id: 28, name: 'Teflon & Plastic', categoryId: 4 },
      { id: 29, name: 'Plastic Drum (Blue)', categoryId: 4 },
      { id: 30, name: 'Wooden', categoryId: 5 },
      { id: 31, name: 'Carton', categoryId: 5 },
      { id: 32, name: 'Plywood', categoryId: 5 },
      { id: 33, name: 'Glass', categoryId: 6 },
      { id: 34, name: 'Mirror', categoryId: 6 },
      { id: 35, name: 'Dust', categoryId: 7 },
      { id: 36, name: 'Paper', categoryId: 7 },
      { id: 37, name: 'Sweeping junk', categoryId: 7 },
    ];
    await Item.insertMany(initialItems);
  }
  res.json({ success: true });
});

app.get('/api/backup/full', requireAuth, async (req, res) => {
  try {
    const [
      categories, items, units, firmMasters, inwardEntries, outwardEntries, inventoryBalances,
      bvpScrapEntries, bvpCoachEntries, bvpSurveyEntries, bvpMpEntries, bvpMonthlyManualEntries,
      mcrExtras, mcrEdits, attendanceRegisters, contracts, tasks
    ] = await Promise.all([
      Category.find({}, '-_id -__v').lean(),
      Item.find({}, '-_id -__v').lean(),
      Unit.find({}, '-_id -__v').lean(),
      FirmMaster.find({}, '-_id -__v').lean(),
      Inward.find({}, '-_id -__v').lean(),
      Outward.find({}, '-_id -__v').lean(),
      InventoryBalance.find({}, '-_id -__v').lean(),
      BvpScrapEntry.find({}, '-_id -__v').lean(),
      BvpCoachEntry.find({}, '-_id -__v').lean(),
      BvpSurveyEntry.find({}, '-_id -__v').lean(),
      BvpMpEntry.find({}, '-_id -__v').lean(),
      BvpMonthlyManualEntry.find({}, '-_id -__v').lean(),
      McrExtra.find({}, '-_id -__v').lean(),
      McrEdit.find({}, '-_id -__v').lean(),
      AttendanceRegister.find({}, '-_id -__v').lean(),
      Contract.find({}, '-_id -__v').lean(),
      TaskModel.find({}, '-_id -__v').lean(),
    ]);
    res.json({
      version: 2,
      timestamp: new Date().toISOString(),
      categories, items, units, firmMasters, inwardEntries, outwardEntries, inventoryBalances,
      bvpScrapEntries, bvpCoachEntries, bvpSurveyEntries, bvpMpEntries, bvpMonthlyManualEntries,
      mcrExtras, mcrEdits, attendanceRegisters, contracts, tasks
    });
  } catch (err) {
    console.error('Full backup export error:', err);
    res.status(500).json({ error: 'Backup export failed', details: String(err) });
  }
});

app.post('/api/backup', requireAuth, async (req, res) => {
  try {
    const {
      categories, items, units, firmMasters, inwardEntries, outwardEntries, inventoryBalances,
      bvpScrapEntries, bvpCoachEntries, bvpSurveyEntries, bvpMpEntries, bvpMonthlyManualEntries,
      mcrExtras, mcrEdits, attendanceRegisters, contracts, tasks
    } = req.body;

    const replaceCol = async (Model, arr) => {
      if (!Array.isArray(arr)) return;
      await Model.deleteMany({});
      if (arr.length) await Model.insertMany(arr, { ordered: false });
      // Sync atomic counter for numeric-id models
      const maxId = arr.reduce((m, x) => (typeof x.id === 'number' && x.id > m ? x.id : m), 0);
      if (maxId > 0) {
        await Counter.findOneAndUpdate({ _id: Model.modelName }, { seq: maxId }, { upsert: true });
      }
    };

    await replaceCol(Category, categories);
    await replaceCol(Item, items);
    await replaceCol(Unit, units);
    await replaceCol(FirmMaster, firmMasters);
    await replaceCol(Inward, inwardEntries);
    await replaceCol(Outward, outwardEntries);
    await replaceCol(InventoryBalance, inventoryBalances);
    await replaceCol(BvpScrapEntry, bvpScrapEntries);
    await replaceCol(BvpCoachEntry, bvpCoachEntries);
    await replaceCol(BvpSurveyEntry, bvpSurveyEntries);
    await replaceCol(BvpMpEntry, bvpMpEntries);
    await replaceCol(BvpMonthlyManualEntry, bvpMonthlyManualEntries);
    await replaceCol(McrExtra, mcrExtras);
    await replaceCol(McrEdit, mcrEdits);
    await replaceCol(AttendanceRegister, attendanceRegisters);
    await replaceCol(Contract, contracts);
    await replaceCol(TaskModel, tasks);

    logAudit({
      action: 'BACKUP',
      collection: 'Database',
      recordId: 'restore',
      user: req.user?.username || 'admin',
      summary: 'Restored database from JSON backup'
    });
    res.json({ success: true });
  } catch (err) {
    console.error('Backup restore error:', err);
    res.status(500).json({ error: 'Backup restore failed', details: String(err) });
  }
});

// ========== Document Manager Schema ==========
const DocumentSchema = new mongoose.Schema({
  name: { type: String, required: true },
  folder: { type: String, default: 'root' }, // folder path e.g. "Lots/2026/July"
  cloudinaryPublicId: { type: String, required: true },
  url: { type: String, required: true },
  thumbnailUrl: { type: String },
  resourceType: { type: String, default: 'raw' }, // 'image' or 'raw' — for signed URL generation
  type: { type: String, enum: ['pdf', 'image', 'excel', 'word', 'text', 'other'], default: 'other' },
  size: { type: Number, default: 0 }, // bytes
  uploadedAt: { type: Date, default: Date.now },
  uploadedBy: { type: String, default: 'User' },
  tags: [String]
});
DocumentSchema.index({ folder: 1, uploadedAt: -1 });
const Document = mongoose.model('Document', DocumentSchema);

const FolderSchema = new mongoose.Schema({
  name: { type: String, required: true },
  path: { type: String, required: true, unique: true }, // full path e.g. "Lots/2026/July"
  parent: { type: String, default: 'root' }, // parent folder path
  createdAt: { type: Date, default: Date.now }
});
const Folder = mongoose.model('Folder', FolderSchema);

// ===== Helper: detect file type =====
function detectFileType(mimetype) {
  if (mimetype === 'application/pdf') return 'pdf';
  if (mimetype.startsWith('image/')) return 'image';
  if (mimetype.includes('excel') || mimetype.includes('spreadsheet')) return 'excel';
  if (mimetype.includes('word') || mimetype.includes('wordprocessing')) return 'word';
  if (mimetype === 'text/plain') return 'text';
  return 'other';
}

// ===== GET all folders =====
app.get('/api/folders', async (req, res) => {
  try {
    const folders = await Folder.find({}, '-__v').sort('path');
    res.json(folders);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch folders' });
  }
});

// ===== POST create folder =====
app.post('/api/folders', async (req, res) => {
  try {
    const { name, parent = 'root' } = req.body;
    if (!name) return res.status(400).json({ error: 'Folder name required' });
    const cleanName = name.trim().replace(/[/\\]/g, '-');
    const fullPath = parent === 'root' ? cleanName : `${parent}/${cleanName}`;
    const existing = await Folder.findOne({ path: fullPath });
    if (existing) return res.status(400).json({ error: 'Folder already exists' });
    const folder = await Folder.create({ name: cleanName, path: fullPath, parent });
    const ret = folder.toObject(); delete ret.__v;
    res.json(ret);
  } catch (err) {
    console.error('Folder create error:', err);
    res.status(500).json({ error: 'Failed to create folder' });
  }
});

// ===== DELETE folder (only if empty) =====
app.delete('/api/folders/:id', async (req, res) => {
  try {
    const folder = await Folder.findById(req.params.id);
    if (!folder) return res.status(404).json({ error: 'Folder not found' });
    const fileCount = await Document.countDocuments({ folder: folder.path });
    const subFolderCount = await Folder.countDocuments({ parent: folder.path });
    if (fileCount > 0 || subFolderCount > 0) {
      return res.status(400).json({ error: `Folder not empty. ${fileCount} file(s) aur ${subFolderCount} subfolder(s) hain. Pehle inhein delete karein.` });
    }
    await Folder.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete folder' });
  }
});

// ===== GET documents (optionally by folder) =====
app.get('/api/documents', async (req, res) => {
  try {
    const { folder } = req.query;
    const query = folder ? { folder } : {};
    const docs = await Document.find(query, '-__v').sort('-uploadedAt');
    res.json(docs);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch documents' });
  }
});

// ===== POST upload file to Cloudinary + save in MongoDB =====
app.post('/api/documents/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const { folder = 'root', uploadedBy = 'User' } = req.body;
    const fileType = detectFileType(req.file.mimetype);
    
    // Cloudinary folder path (root → scrap-ledger/root)
    const cloudinaryFolder = `scrap-ledger/${folder}`;
    const resourceType = fileType === 'image' ? 'image' : 'raw';
    
    // Upload buffer to Cloudinary as PRIVATE (not publicly accessible)
    const uploadResult = await new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: cloudinaryFolder,
          resource_type: resourceType,
          type: 'private',           // ⭐ Private — direct URL kaam nahi karegi
          use_filename: true,
          unique_filename: true,
        },
        (error, result) => {
          if (error) reject(error);
          else resolve(result);
        }
      );
      uploadStream.end(req.file.buffer);
    });
    
    // Save metadata in MongoDB (url is the private url, not publicly accessible)
    const doc = await Document.create({
      name: req.file.originalname,
      folder,
      cloudinaryPublicId: uploadResult.public_id,
      url: uploadResult.secure_url,       // stored but NOT directly usable
      thumbnailUrl: null,                 // thumbnails also via signed URL
      resourceType,                       // store for signed URL generation
      type: fileType,
      size: req.file.size,
      uploadedBy,
      tags: [folder]
    });
    
    const ret = doc.toObject(); delete ret.__v;
    res.json(ret);
  } catch (err) {
    console.error('Upload error:', err);
    res.status(500).json({ error: 'Upload failed', details: String(err) });
  }
});

// ===== GET signed URL for private document (valid 1 hour) =====
app.get('/api/documents/:id/signed-url', async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    
    const resourceType = doc.resourceType || (doc.type === 'image' ? 'image' : 'raw');
    const expiresAt = Math.floor(Date.now() / 1000) + 3600; // 1 hour from now
    
    // Generate signed URL — expires in 1 hour
    const signedUrl = cloudinary.url(doc.cloudinaryPublicId, {
      resource_type: resourceType,
      type: 'private',
      sign_url: true,
      expires_at: expiresAt,
      secure: true,
    });
    
    res.json({ 
      url: signedUrl, 
      expiresAt,
      expiresIn: '1 hour'
    });
  } catch (err) {
    console.error('Signed URL error:', err);
    res.status(500).json({ error: 'Failed to generate signed URL' });
  }
});

// ===== DELETE document (Cloudinary + MongoDB) =====
app.delete('/api/documents/:id', async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    
    // Delete from Cloudinary (private type)
    const resourceType = doc.resourceType || (doc.type === 'image' ? 'image' : 'raw');
    await cloudinary.uploader.destroy(doc.cloudinaryPublicId, {
      resource_type: resourceType,
      type: 'private',
    }).catch(err => console.warn('Cloudinary delete warning:', err.message));
    
    // Delete from MongoDB
    await Document.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Document delete error:', err);
    res.status(500).json({ error: 'Failed to delete document' });
  }
});

// ===== GET Cloudinary storage usage =====
app.get('/api/cloudinary/usage', async (req, res) => {
  try {
    const usage = await cloudinary.api.usage();
    res.json({
      usedBytes: usage.storage.usage,
      usedGB: (usage.storage.usage / (1024 * 1024 * 1024)).toFixed(3),
      limitGB: 25,
      percentUsed: ((usage.storage.usage / (25 * 1024 * 1024 * 1024)) * 100).toFixed(2)
    });
  } catch (err) {
    console.error('Usage fetch error:', err);
    res.status(500).json({ error: 'Failed to fetch usage' });
  }
});

// ========== MCR View — MongoDB Models ==========
// Stores extra (new) rows added by user
const McrExtraSchema = new mongoose.Schema({
  section: { type: String, required: true, enum: ['lot', 'coach', 'wta', 'mp'] },
  rowId:   { type: String, required: true }, // client-side generated uid
  data:    { type: mongoose.Schema.Types.Mixed, required: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
McrExtraSchema.index({ section: 1, rowId: 1 }, { unique: true });
const McrExtra = mongoose.model('McrExtra', McrExtraSchema);

// Stores edits made to base JSON rows
const McrEditSchema = new mongoose.Schema({
  section: { type: String, required: true, enum: ['lot', 'coach', 'wta', 'mp'] },
  rowId:   { type: String, required: true }, // original row id from JSON
  data:    { type: mongoose.Schema.Types.Mixed, required: true },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now }
});
McrEditSchema.index({ section: 1, rowId: 1 }, { unique: true });
const McrEdit = mongoose.model('McrEdit', McrEditSchema);

// ========== MCR View — API Routes ==========

// GET all extras for a section
app.get('/api/mcr/:section/extras', async (req, res) => {
  try {
    const docs = await McrExtra.find({ section: req.params.section }, '-_id -__v').sort('createdAt');
    res.json(docs.map(d => ({ ...d.data, id: d.rowId, _isNew: true })));
  } catch (err) {
    console.error('MCR extras GET error:', err);
    res.status(500).json({ error: 'Failed to fetch MCR extras' });
  }
});

// POST — add or update an extra row
app.post('/api/mcr/:section/extras', async (req, res) => {
  try {
    const { rowId, data } = req.body;
    if (!rowId) return res.status(400).json({ error: 'rowId required' });
    await McrExtra.findOneAndUpdate(
      { section: req.params.section, rowId },
      { section: req.params.section, rowId, data, updatedAt: new Date() },
      { upsert: true, returnDocument: 'after' }
    );
    res.json({ success: true });
  } catch (err) {
    console.error('MCR extras POST error:', err);
    res.status(500).json({ error: 'Failed to save MCR extra' });
  }
});

// DELETE an extra row
app.delete('/api/mcr/:section/extras/:rowId', async (req, res) => {
  try {
    await McrExtra.findOneAndDelete({ section: req.params.section, rowId: req.params.rowId });
    res.json({ success: true });
  } catch (err) {
    console.error('MCR extras DELETE error:', err);
    res.status(500).json({ error: 'Failed to delete MCR extra' });
  }
});

// GET all edits for a section
app.get('/api/mcr/:section/edits', async (req, res) => {
  try {
    const docs = await McrEdit.find({ section: req.params.section }, '-_id -__v');
    // Return as { rowId: editData } map
    const result = {};
    docs.forEach(d => { result[d.rowId] = d.data; });
    res.json(result);
  } catch (err) {
    console.error('MCR edits GET error:', err);
    res.status(500).json({ error: 'Failed to fetch MCR edits' });
  }
});

// POST — save an edit for a base row (merges with existing edits instead of overwriting)
app.post('/api/mcr/:section/edits', requireAuth, async (req, res) => {
  try {
    const { rowId, data, replace = false } = req.body;
    if (!rowId) return res.status(400).json({ error: 'rowId required' });
    let mergedData = data || {};
    if (!replace) {
      const existing = await McrEdit.findOne({ section: req.params.section, rowId }).lean();
      if (existing && existing.data && typeof existing.data === 'object') {
        mergedData = { ...existing.data, ...mergedData };
      }
    }
    await McrEdit.findOneAndUpdate(
      { section: req.params.section, rowId },
      { section: req.params.section, rowId, data: mergedData, updatedAt: new Date() },
      { upsert: true, returnDocument: 'after' }
    );
    res.json({ success: true, data: mergedData });
  } catch (err) {
    console.error('MCR edits POST error:', err);
    res.status(500).json({ error: 'Failed to save MCR edit' });
  }
});

// DELETE an edit (revert to original)
app.delete('/api/mcr/:section/edits/:rowId', async (req, res) => {
  try {
    await McrEdit.findOneAndDelete({ section: req.params.section, rowId: req.params.rowId });
    res.json({ success: true });
  } catch (err) {
    console.error('MCR edits DELETE error:', err);
    res.status(500).json({ error: 'Failed to delete MCR edit' });
  }
});

// POST — Bulk migrate localStorage data to MongoDB
app.post('/api/mcr/migrate', async (req, res) => {
  try {
    const { sections } = req.body;
    // sections = { lot: { extras: [...], edits: {...} }, coach: {...}, wta: {...}, mp: {...} }
    let totalExtras = 0, totalEdits = 0;
    
    for (const [section, sectionData] of Object.entries(sections || {})) {
      const { extras = [], edits = {} } = sectionData;
      
      // Bulk upsert extras
      if (extras.length > 0) {
        const extraOps = extras.map(row => ({
          updateOne: {
            filter: { section, rowId: row.id },
            update: { $set: { section, rowId: row.id, data: row, updatedAt: new Date() } },
            upsert: true
          }
        }));
        await McrExtra.bulkWrite(extraOps, { ordered: false });
        totalExtras += extras.length;
      }
      
      // Bulk upsert edits
      const editEntries = Object.entries(edits);
      if (editEntries.length > 0) {
        const editOps = editEntries.map(([rowId, data]) => ({
          updateOne: {
            filter: { section, rowId },
            update: { $set: { section, rowId, data, updatedAt: new Date() } },
            upsert: true
          }
        }));
        await McrEdit.bulkWrite(editOps, { ordered: false });
        totalEdits += editEntries.length;
      }
    }
    
    res.json({ success: true, totalExtras, totalEdits });
  } catch (err) {
    console.error('MCR migrate error:', err);
    res.status(500).json({ error: 'Migration failed', details: String(err) });
  }
});

// ========== Attendance Register Schema ==========
const AttendanceEmployeeSchema = new mongoose.Schema({
  id: String,
  sr: Number,
  name: String,
  pf: String,
  tno: String,
  category: String,
  workOrder: String,
  status: [String],
  // ✅ FIX: Manual Time Sheet overrides (CR/LEAVE/NH/DUTY editable in TS preview)
  tsOverride: {
    cr:    { type: Number, default: undefined },
    leave: { type: Number, default: undefined },
    nh:    { type: Number, default: undefined },
    duty:  { type: Number, default: undefined },
  },
}, { _id: false });

const AttendanceRegisterSchema = new mongoose.Schema({
  year: { type: Number, required: true },
  month: { type: Number, required: true }, // 0-indexed (0=Jan, 6=Jul)
  employees: [AttendanceEmployeeSchema],
  tsHeader: { type: mongoose.Schema.Types.Mixed, default: undefined },
  locked: { type: Boolean, default: false },
  holidays: { type: [Number], default: [] },
  updatedAt: { type: Date, default: Date.now },
});
AttendanceRegisterSchema.index({ year: 1, month: 1 }, { unique: true });
const AttendanceRegister = mongoose.model('AttendanceRegister', AttendanceRegisterSchema);

// GET — fetch attendance employees for a given year & month
app.get('/api/attendance/:year/:month', async (req, res) => {
  try {
    const year = parseInt(req.params.year, 10);
    const month = parseInt(req.params.month, 10);
    const doc = await AttendanceRegister.findOne({ year, month });
    res.json(doc ? doc.employees : []);
  } catch (err) {
    console.error('Attendance GET error:', err);
    res.status(500).json({ error: 'Failed to fetch attendance data' });
  }
});

// PUT — upsert (save/update) attendance employees for a given year & month
app.put('/api/attendance/:year/:month', requireAuth, async (req, res) => {
  try {
    const year = parseInt(req.params.year, 10);
    const month = parseInt(req.params.month, 10);
    const { employees } = req.body;
    if (!Array.isArray(employees)) return res.status(400).json({ error: 'employees array required' });
    const existing = await AttendanceRegister.findOne({ year, month }).lean();
    if (existing?.locked) {
      return res.status(423).json({ error: 'This month is locked. Unlock it first to make changes.' });
    }
    await AttendanceRegister.findOneAndUpdate(
      { year, month },
      { $set: { year, month, employees, updatedAt: new Date() } },
      { upsert: true, returnDocument: 'after' }
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Attendance PUT error:', err);
    res.status(500).json({ error: 'Failed to save attendance data' });
  }
});

// GET — fetch attendance month metadata (tsHeader, locked, holidays)
app.get('/api/attendance/:year/:month/meta', async (req, res) => {
  try {
    const year = parseInt(req.params.year, 10);
    const month = parseInt(req.params.month, 10);
    const doc = await AttendanceRegister.findOne({ year, month }, 'tsHeader locked holidays updatedAt').lean();
    res.json({
      tsHeader: doc?.tsHeader || null,
      locked: !!doc?.locked,
      holidays: Array.isArray(doc?.holidays) ? doc.holidays : [],
      updatedAt: doc?.updatedAt || null
    });
  } catch (err) {
    console.error('Attendance meta GET error:', err);
    res.status(500).json({ error: 'Failed to fetch attendance metadata' });
  }
});

// PUT — update attendance month metadata (tsHeader, locked, holidays)
app.put('/api/attendance/:year/:month/meta', requireAuth, async (req, res) => {
  try {
    const year = parseInt(req.params.year, 10);
    const month = parseInt(req.params.month, 10);
    const { tsHeader, locked, holidays } = req.body || {};
    const $set = { updatedAt: new Date() };
    if (tsHeader !== undefined) $set.tsHeader = tsHeader;
    if (typeof locked === 'boolean') $set.locked = locked;
    if (Array.isArray(holidays)) $set.holidays = holidays;
    await AttendanceRegister.findOneAndUpdate(
      { year, month },
      { $set, $setOnInsert: { year, month, employees: [] } },
      { upsert: true, returnDocument: 'after' }
    );
    if (typeof locked === 'boolean') {
      logAudit({
        action: 'LOCK',
        collection: 'AttendanceRegister',
        recordId: `${year}-${month + 1}`,
        user: req.user?.username || 'admin',
        summary: `${locked ? 'Locked' : 'Unlocked'} attendance ${year}-${month + 1}`
      });
    }
    res.json({ success: true });
  } catch (err) {
    console.error('Attendance meta PUT error:', err);
    res.status(500).json({ error: 'Failed to save attendance metadata' });
  }
});

// ========== Contracts Cloud Storage (Equipment & Manpower) ==========
const ContractSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  type: { type: String, enum: ['equipment', 'manpower'], required: true },
  status: { type: String, default: 'active' },
  name: String,
  firm: String,
  loaNo: String,
  loaDate: String,
  expiryDate: String,
  natureOfWork: String,
  unit: String,
  timeMode: String,
  sanctionedQty: mongoose.Schema.Types.Mixed,
  ratePerUnit: Number,
  gstRate: Number,
  vehicles: [String],
  months: [mongoose.Schema.Types.Mixed],
  updatedAt: { type: Date, default: Date.now }
});
const Contract = mongoose.model('Contract', ContractSchema);

app.get('/api/contracts', async (req, res) => {
  try {
    const docs = await Contract.find({}, '-_id -__v').sort({ updatedAt: -1 }).lean();
    res.json(docs);
  } catch (err) {
    console.error('Contracts GET error:', err);
    res.status(500).json({ error: 'Failed to fetch contracts' });
  }
});

app.put('/api/contracts/sync', requireAuth, async (req, res) => {
  try {
    const { contracts } = req.body || {};
    if (!Array.isArray(contracts)) return res.status(400).json({ error: 'contracts array required' });
    const ids = contracts.map(c => c.id).filter(Boolean);
    if (contracts.length > 0) {
      const ops = contracts.map(c => ({
        updateOne: {
          filter: { id: c.id },
          update: { $set: { ...c, updatedAt: new Date() } },
          upsert: true
        }
      }));
      await Contract.bulkWrite(ops, { ordered: false });
    }
    await Contract.deleteMany({ id: { $nin: ids } });
    res.json({ success: true, count: contracts.length });
  } catch (err) {
    console.error('Contracts sync error:', err);
    res.status(500).json({ error: 'Failed to sync contracts' });
  }
});

app.delete('/api/contracts/:id', requireAuth, async (req, res) => {
  try {
    const existing = await Contract.findOne({ id: req.params.id }, '-_id -__v').lean();
    if (existing) {
      await TrashItem.create({
        collection: 'Contract',
        recordId: req.params.id,
        label: existing.name || req.params.id,
        data: existing,
        deletedBy: req.user?.username || 'admin'
      }).catch(() => {});
    }
    await Contract.findOneAndDelete({ id: req.params.id });
    res.json({ success: true });
  } catch (err) {
    console.error('Contract DELETE error:', err);
    res.status(500).json({ error: 'Failed to delete contract' });
  }
});

// ========== Tasks Cloud Storage ==========
const TaskSchema = new mongoose.Schema({
  id: { type: String, required: true, unique: true },
  title: String,
  note: String,
  date: String,
  time: String,
  priority: String,
  category: String,
  recur: String,
  subtasks: [mongoose.Schema.Types.Mixed],
  reminders: [String],
  completed: Boolean,
  createdAt: String,
  updatedAt: { type: Date, default: Date.now }
});
const TaskModel = mongoose.model('Task', TaskSchema);

app.get('/api/tasks', async (req, res) => {
  try {
    const docs = await TaskModel.find({}, '-_id -__v').sort({ date: 1, time: 1 }).lean();
    res.json(docs);
  } catch (err) {
    console.error('Tasks GET error:', err);
    res.status(500).json({ error: 'Failed to fetch tasks' });
  }
});

app.put('/api/tasks/sync', requireAuth, async (req, res) => {
  try {
    const { tasks } = req.body || {};
    if (!Array.isArray(tasks)) return res.status(400).json({ error: 'tasks array required' });
    const ids = tasks.map(t => t.id).filter(Boolean);
    if (tasks.length > 0) {
      const ops = tasks.map(t => ({
        updateOne: {
          filter: { id: t.id },
          update: { $set: { ...t, updatedAt: new Date() } },
          upsert: true
        }
      }));
      await TaskModel.bulkWrite(ops, { ordered: false });
    }
    await TaskModel.deleteMany({ id: { $nin: ids } });
    res.json({ success: true, count: tasks.length });
  } catch (err) {
    console.error('Tasks sync error:', err);
    res.status(500).json({ error: 'Failed to sync tasks' });
  }
});

// ========== Audit Logs & Recycle Bin (Trash) APIs ==========
const RESTORABLE_MODELS = {
  Category,
  Unit,
  Item,
  FirmMaster,
  InwardEntry: Inward,
  OutwardEntry: Outward,
  InventoryBalance,
  Contract
};

app.get('/api/audit-logs', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const logs = await AuditLog.find({}, '-__v').sort({ timestamp: -1 }).limit(limit).lean();
    res.json(logs);
  } catch (err) {
    console.error('Audit logs GET error:', err);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

app.get('/api/trash', async (req, res) => {
  try {
    const items = await TrashItem.find({}, '-__v').sort({ deletedAt: -1 }).limit(200).lean();
    res.json(items);
  } catch (err) {
    console.error('Trash GET error:', err);
    res.status(500).json({ error: 'Failed to fetch trash items' });
  }
});

app.post('/api/trash/:id/restore', requireAuth, async (req, res) => {
  try {
    const trash = await TrashItem.findById(req.params.id);
    if (!trash) return res.status(404).json({ error: 'Trash item not found' });
    const TargetModel = RESTORABLE_MODELS[trash.collection];
    if (!TargetModel) return res.status(400).json({ error: `Collection ${trash.collection} cannot be restored automatically` });
    const filter = trash.collection === 'InventoryBalance'
      ? { itemId: trash.data.itemId }
      : { id: trash.data.id };
    await TargetModel.findOneAndUpdate(filter, { $set: trash.data }, { upsert: true });
    await TrashItem.findByIdAndDelete(req.params.id);
    logAudit({
      action: 'RESTORE',
      collection: trash.collection,
      recordId: trash.recordId,
      user: req.user?.username || 'admin',
      summary: `Restored ${trash.label || trash.recordId} from Recycle Bin`,
      after: trash.data
    });
    res.json({ success: true });
  } catch (err) {
    console.error('Trash restore error:', err);
    res.status(500).json({ error: 'Failed to restore item' });
  }
});

app.delete('/api/trash/:id', requireAuth, async (req, res) => {
  try {
    await TrashItem.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to permanently delete trash item' });
  }
});

// Serve static files from the React app
app.use(express.static(path.join(__dirname, 'dist')));


// The "catchall" handler: for any request that doesn't
// match one above, send back React's index.html file.
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

const PORT = process.env.PORT || 5001;
app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
