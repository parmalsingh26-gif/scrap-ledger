import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { User } from '../models/User.js';
import { getJwtSecret } from '../middleware/auth.js';

const router = express.Router();
const authAttempts = new Map();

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

// Seed initial admin user if none exists
router.post('/seed', async (req, res) => {
  try {
    const count = await User.countDocuments();
    if (count === 0) {
      const admin = new User({ username: 'admin', password: process.env.DEFAULT_ADMIN_PASSWORD || 'admin123' });
      await admin.save();
      return res.json({ success: true, message: 'Default admin user seeded' });
    }
    res.json({ success: false, message: 'Users already exist' });
  } catch {
    res.status(500).json({ error: 'Failed to seed user' });
  }
});

router.post('/login', rateLimitAuth, async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    const user = await User.findOne({ username });
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { id: user._id, username: user.username },
      getJwtSecret(),
      { expiresIn: '24h' }
    );

    res.json({ token, username: user.username });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

router.post('/verify-pin', rateLimitAuth, async (req, res) => {
  try {
    const { type = 'admin', pin } = req.body || {};
    const adminUser = await User.findOne({ username: 'admin' });
    const field = type === 'notebook' ? 'notebookPinHash' : 'adminPinHash';
    const defaultPin = type === 'notebook' ? '1232' : '1234';
    const storedHash = adminUser?.[field];

    const valid = storedHash ? await bcrypt.compare(String(pin), storedHash) : String(pin) === defaultPin;
    if (!valid) return res.status(401).json({ error: 'Incorrect PIN' });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'PIN verification failed' });
  }
});

router.post('/change-pin', rateLimitAuth, async (req, res) => {
  try {
    const { type = 'admin', oldPin, newPin } = req.body || {};
    if (!newPin || String(newPin).length < 4) {
      return res.status(400).json({ error: 'PIN must be at least 4 characters' });
    }
    const adminUser = await User.findOne({ username: 'admin' });
    if (!adminUser) return res.status(404).json({ error: 'Admin user not found' });

    const field = type === 'notebook' ? 'notebookPinHash' : 'adminPinHash';
    const defaultPin = type === 'notebook' ? '1232' : '1234';
    const storedHash = adminUser[field];

    const valid = storedHash ? await bcrypt.compare(String(oldPin), storedHash) : String(oldPin) === defaultPin;
    if (!valid) return res.status(401).json({ error: 'Incorrect current PIN' });

    const salt = await bcrypt.genSalt(10);
    adminUser[field] = await bcrypt.hash(String(newPin), salt);
    await adminUser.save();
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to update PIN' });
  }
});

router.post('/change-password', rateLimitAuth, async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body || {};
    if (!newPassword || String(newPassword).length < 4) {
      return res.status(400).json({ error: 'Password must be at least 4 characters' });
    }
    const user = await User.findOne({ username: 'admin' });
    if (!user) return res.status(404).json({ error: 'User not found' });
    const isMatch = await user.comparePassword(String(oldPassword));
    if (!isMatch) return res.status(401).json({ error: 'Incorrect current password' });

    user.password = String(newPassword);
    await user.save();
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to update password' });
  }
});

export default router;
