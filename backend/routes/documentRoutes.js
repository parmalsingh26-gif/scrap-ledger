import express from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { v2 as cloudinary } from 'cloudinary';
import { Document, Folder } from '../models/Document.js';

const router = express.Router();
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

function detectFileType(mimetype) {
  if (mimetype === 'application/pdf') return 'pdf';
  if (mimetype.startsWith('image/')) return 'image';
  if (mimetype.includes('excel') || mimetype.includes('spreadsheet')) return 'excel';
  if (mimetype.includes('word') || mimetype.includes('wordprocessing')) return 'word';
  if (mimetype.startsWith('text/')) return 'text';
  return 'other';
}

// ===== GET all folders =====
router.get('/folders', async (req, res) => {
  try {
    const folders = await Folder.find({}, '-__v').sort('path');
    res.json(folders);
  } catch {
    res.status(500).json({ error: 'Failed to fetch folders' });
  }
});

// ===== POST create folder =====
router.post('/folders', async (req, res) => {
  try {
    const { name, parent = 'root' } = req.body;
    if (!name) return res.status(400).json({ error: 'Folder name is required' });

    const cleanName = name.trim().replace(/[/\\]/g, '-');
    const fullPath = parent === 'root' ? cleanName : `${parent}/${cleanName}`;

    const existing = await Folder.findOne({ path: fullPath });
    if (existing) return res.status(400).json({ error: 'Folder already exists' });

    const folder = await Folder.create({ name: cleanName, path: fullPath, parent });
    const ret = folder.toObject();
    delete ret.__v;
    res.json(ret);
  } catch (err) {
    console.error('Folder create error:', err);
    res.status(500).json({ error: 'Failed to create folder' });
  }
});

// ===== DELETE folder by ObjectId or path (empty check enforced) =====
router.delete('/folders/:idOrPath(*)', async (req, res) => {
  try {
    const param = req.params.idOrPath;
    const isObjId = mongoose.Types.ObjectId.isValid(param);
    const folder = isObjId
      ? await Folder.findById(param)
      : await Folder.findOne({ path: param });

    if (!folder) return res.status(404).json({ error: 'Folder not found' });

    const fileCount = await Document.countDocuments({ folder: folder.path });
    const subFolderCount = await Folder.countDocuments({ parent: folder.path });
    if (fileCount > 0 || subFolderCount > 0) {
      return res.status(400).json({
        error: `Folder not empty. ${fileCount} file(s) aur ${subFolderCount} subfolder(s) hain. Pehle inhein delete karein.`
      });
    }

    await Folder.findByIdAndDelete(folder._id);
    res.json({ success: true });
  } catch (err) {
    console.error('Folder delete error:', err);
    res.status(500).json({ error: 'Failed to delete folder' });
  }
});

// ===== GET documents (optionally by folder & search) =====
router.get('/documents', async (req, res) => {
  try {
    const { folder, search } = req.query;
    const query = {};
    if (folder) query.folder = folder;
    if (search) query.name = { $regex: search, $options: 'i' };
    const docs = await Document.find(query, '-__v').sort({ uploadedAt: -1 });
    res.json(docs);
  } catch {
    res.status(500).json({ error: 'Failed to fetch documents' });
  }
});

// ===== POST upload private file to Cloudinary + save in MongoDB =====
router.post('/documents/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file provided' });
    const { folder = 'root', uploadedBy = 'User', tags = '' } = req.body;

    const fileType = detectFileType(req.file.mimetype);
    const cloudinaryFolder = `scrap-ledger/${folder}`;
    const resourceType = fileType === 'image' ? 'image' : 'raw';

    const uploadResult = await new Promise((resolve, reject) => {
      const uploadStream = cloudinary.uploader.upload_stream(
        {
          folder: cloudinaryFolder,
          resource_type: resourceType,
          type: 'private',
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

    const parsedTags = tags
      ? String(tags).split(',').map(t => t.trim()).filter(Boolean)
      : [folder];

    const doc = await Document.create({
      name: req.file.originalname,
      folder,
      cloudinaryPublicId: uploadResult.public_id,
      url: uploadResult.secure_url,
      thumbnailUrl: null,
      resourceType,
      type: fileType,
      size: req.file.size,
      uploadedBy,
      tags: parsedTags,
    });

    const ret = doc.toObject();
    delete ret.__v;
    res.json(ret);
  } catch (err) {
    console.error('Upload Error:', err);
    res.status(500).json({ error: 'File upload failed', details: String(err) });
  }
});

// ===== GET signed URL for private document (valid 1 hour) =====
router.get('/documents/:id/signed-url', async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });

    const resourceType = doc.resourceType || (doc.type === 'image' ? 'image' : 'raw');
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;

    const signedUrl = cloudinary.url(doc.cloudinaryPublicId, {
      resource_type: resourceType,
      type: 'private',
      sign_url: true,
      expires_at: expiresAt,
      secure: true,
    });

    res.json({ url: signedUrl, expiresAt, expiresIn: '1 hour' });
  } catch (err) {
    console.error('Signed URL error:', err);
    res.status(500).json({ error: 'Failed to generate signed URL' });
  }
});

// ===== DELETE document (Cloudinary + MongoDB) =====
router.delete('/documents/:id', async (req, res) => {
  try {
    const doc = await Document.findById(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });

    const resourceType = doc.resourceType || (doc.type === 'image' ? 'image' : 'raw');
    await cloudinary.uploader.destroy(doc.cloudinaryPublicId, {
      resource_type: resourceType,
      type: 'private',
    }).catch(() => {});
    // Also clean up if legacy public upload
    await cloudinary.uploader.destroy(doc.cloudinaryPublicId, {
      resource_type: resourceType,
    }).catch(() => {});

    await Document.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (err) {
    console.error('Document delete error:', err);
    res.status(500).json({ error: 'Failed to delete document' });
  }
});

// ===== POST download URL (legacy compatibility) =====
router.post('/documents/download-url', async (req, res) => {
  try {
    const { publicId, resourceType } = req.body;
    if (!publicId) return res.status(400).json({ error: 'publicId is required' });

    const timestamp = Math.round(Date.now() / 1000);
    const signature = cloudinary.utils.api_sign_request({ timestamp }, process.env.CLOUDINARY_API_SECRET);
    const downloadUrl = `https://api.cloudinary.com/v1_1/${process.env.CLOUDINARY_CLOUD_NAME}/${resourceType || 'raw'}/download?public_id=${encodeURIComponent(publicId)}&timestamp=${timestamp}&signature=${signature}&api_key=${process.env.CLOUDINARY_API_KEY}`;

    res.json({ url: downloadUrl });
  } catch {
    res.status(500).json({ error: 'Failed to generate download URL' });
  }
});

// ===== GET Cloudinary storage usage =====
router.get('/cloudinary/usage', async (req, res) => {
  try {
    const usage = await cloudinary.api.usage();
    const usedBytes = usage?.storage?.usage || 0;
    res.json({
      usedBytes,
      usedGB: (usedBytes / (1024 * 1024 * 1024)).toFixed(3),
      limitGB: 25,
      percentUsed: ((usedBytes / (25 * 1024 * 1024 * 1024)) * 100).toFixed(2)
    });
  } catch (err) {
    console.error('Usage fetch error:', err);
    res.status(500).json({ error: 'Failed to fetch usage' });
  }
});

export default router;
