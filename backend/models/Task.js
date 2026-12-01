import mongoose from 'mongoose';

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
export const TaskModel = mongoose.model('Task', TaskSchema);
