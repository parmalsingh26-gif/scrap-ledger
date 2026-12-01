import express from 'express';
import { Category, Unit, Item, FirmMaster } from '../models/BaseData.js';
import { Inward, Outward, InventoryBalance } from '../models/Inventory.js';
import { BvpScrapEntry, BvpCoachEntry, BvpSurveyEntry, BvpMpEntry, BvpMonthlyManualEntry } from '../models/BvpScrap.js';
import { McrExtra, McrEdit } from '../models/Mcr.js';
import { AttendanceRegister } from '../models/Attendance.js';
import { Contract } from '../models/Contract.js';
import { TaskModel } from '../models/Task.js';
import { AuditLog, TrashItem, logAudit } from '../models/AuditLog.js';

const router = express.Router();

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

router.get('/backup/full', async (req, res) => {
  try {
    const [
      categories, units, items, firmMasters, inwardEntries, outwardEntries, inventoryBalances,
      bvpScrapEntries, bvpCoachEntries, bvpSurveyEntries, bvpMpEntries, bvpMonthlyManualEntries,
      mcrExtras, mcrEdits, attendanceRegisters, contracts, tasks
    ] = await Promise.all([
      Category.find({}, '-_id -__v').lean(),
      Unit.find({}, '-_id -__v').lean(),
      Item.find({}, '-_id -__v').lean(),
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
      exportedAt: new Date().toISOString(),
      categories, units, items, firmMasters, inwardEntries, outwardEntries, inventoryBalances,
      bvpScrapEntries, bvpCoachEntries, bvpSurveyEntries, bvpMpEntries, bvpMonthlyManualEntries,
      mcrExtras, mcrEdits, attendanceRegisters, contracts, tasks
    });
  } catch (err) {
    console.error('Full backup error:', err);
    res.status(500).json({ error: 'Full backup failed' });
  }
});

router.post('/restore/full', async (req, res) => {
  try {
    const d = req.body || {};
    const replaceCol = async (Model, arr) => {
      if (!Array.isArray(arr)) return;
      await Model.deleteMany({});
      if (arr.length) await Model.insertMany(arr, { ordered: false }).catch(() => {});
    };
    await Promise.all([
      replaceCol(Category, d.categories),
      replaceCol(Unit, d.units),
      replaceCol(Item, d.items),
      replaceCol(FirmMaster, d.firmMasters),
      replaceCol(Inward, d.inwardEntries),
      replaceCol(Outward, d.outwardEntries),
      replaceCol(InventoryBalance, d.inventoryBalances),
      replaceCol(BvpScrapEntry, d.bvpScrapEntries),
      replaceCol(BvpCoachEntry, d.bvpCoachEntries),
      replaceCol(BvpSurveyEntry, d.bvpSurveyEntries),
      replaceCol(BvpMpEntry, d.bvpMpEntries),
      replaceCol(BvpMonthlyManualEntry, d.bvpMonthlyManualEntries),
      replaceCol(McrExtra, d.mcrExtras),
      replaceCol(McrEdit, d.mcrEdits),
      replaceCol(AttendanceRegister, d.attendanceRegisters),
      replaceCol(Contract, d.contracts),
      replaceCol(TaskModel, d.tasks),
    ]);
    logAudit({
      action: 'BACKUP',
      collection: 'System',
      recordId: 'full-restore',
      user: req.user?.username || 'admin',
      summary: 'Full database backup restored'
    });
    res.json({ success: true });
  } catch (err) {
    console.error('Full restore error:', err);
    res.status(500).json({ error: 'Full restore failed' });
  }
});

router.get('/audit-logs', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const logs = await AuditLog.find({}, '-__v').sort({ timestamp: -1 }).limit(limit).lean();
    res.json(logs);
  } catch (err) {
    console.error('Audit logs GET error:', err);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
});

router.get('/trash', async (req, res) => {
  try {
    const items = await TrashItem.find({}, '-__v').sort({ deletedAt: -1 }).limit(200).lean();
    res.json(items);
  } catch (err) {
    console.error('Trash GET error:', err);
    res.status(500).json({ error: 'Failed to fetch trash items' });
  }
});

router.post('/trash/:id/restore', async (req, res) => {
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

router.delete('/trash/:id', async (req, res) => {
  try {
    await TrashItem.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to permanently delete trash item' });
  }
});

export default router;
