import mongoose from 'mongoose';

const AuditLogSchema = new mongoose.Schema({
  action: { type: String, required: true }, // CREATE | UPDATE | DELETE | RESTORE | BACKUP | LOCK
  collection: { type: String, required: true },
  recordId: String,
  user: { type: String, default: 'admin' },
  summary: String,
  before: mongoose.Schema.Types.Mixed,
  after: mongoose.Schema.Types.Mixed,
  timestamp: { type: Date, default: Date.now }
});
AuditLogSchema.index({ timestamp: -1 });
AuditLogSchema.index({ collection: 1, timestamp: -1 });
export const AuditLog = mongoose.model('AuditLog', AuditLogSchema);

const TrashItemSchema = new mongoose.Schema({
  collection: { type: String, required: true },
  recordId: { type: String, required: true },
  label: String,
  data: { type: mongoose.Schema.Types.Mixed, required: true },
  deletedBy: { type: String, default: 'admin' },
  deletedAt: { type: Date, default: Date.now }
});
TrashItemSchema.index({ deletedAt: -1 });
export const TrashItem = mongoose.model('TrashItem', TrashItemSchema);

export async function logAudit(entry) {
  try {
    await AuditLog.create(entry);
  } catch (e) {
    console.warn('Audit log skipped:', e.message);
  }
}
