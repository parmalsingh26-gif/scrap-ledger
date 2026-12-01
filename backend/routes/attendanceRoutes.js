import express from 'express';
import { AttendanceRegister } from '../models/Attendance.js';
import { logAudit } from '../models/AuditLog.js';

const router = express.Router();

// GET — fetch attendance employees for a given year & month
router.get('/:year/:month', async (req, res) => {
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

// PUT — upsert (save/update) attendance employees (respects month lock)
router.put('/:year/:month', async (req, res) => {
  try {
    const year = parseInt(req.params.year, 10);
    const month = parseInt(req.params.month, 10);
    const { employees } = req.body;
    if (!Array.isArray(employees)) return res.status(400).json({ error: 'employees array required' });

    const existing = await AttendanceRegister.findOne({ year, month });
    if (existing?.locked) {
      return res.status(423).json({ error: 'Attendance month is locked. Unlock it first to edit.' });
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

// GET — attendance month metadata (TS headers, holidays, lock state)
router.get('/:year/:month/meta', async (req, res) => {
  try {
    const year = parseInt(req.params.year, 10);
    const month = parseInt(req.params.month, 10);
    const doc = await AttendanceRegister.findOne({ year, month }).lean();
    res.json({
      tsHeader: doc?.tsHeader || null,
      locked: Boolean(doc?.locked),
      holidays: Array.isArray(doc?.holidays) ? doc.holidays : []
    });
  } catch {
    res.status(500).json({ error: 'Failed to fetch attendance metadata' });
  }
});

// PUT — update attendance month metadata (TS header, lock status, holidays)
router.put('/:year/:month/meta', async (req, res) => {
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

export default router;
