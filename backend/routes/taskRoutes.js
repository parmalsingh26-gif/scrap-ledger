import express from 'express';
import { TaskModel } from '../models/Task.js';

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    const docs = await TaskModel.find({}, '-_id -__v').sort({ date: 1, time: 1 }).lean();
    res.json(docs);
  } catch (err) {
    console.error('Tasks GET error:', err);
    res.status(500).json({ error: 'Failed to fetch tasks' });
  }
});

router.put('/sync', async (req, res) => {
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

export default router;
