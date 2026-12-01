import jwt from 'jsonwebtoken';
import crypto from 'crypto';

// Runtime-safe JWT secret: uses env JWT_SECRET/AUTH_SECRET, or ephemeral secret in dev/if unset
const EPHEMERAL_FALLBACK = crypto.randomBytes(32).toString('hex');
export function getJwtSecret() {
  return process.env.JWT_SECRET || process.env.AUTH_SECRET || process.env.MONGODB_URI || EPHEMERAL_FALLBACK;
}

export const authMiddleware = (req, res, next) => {
  // Allow health check, auth endpoints, and initial seed endpoints
  if (
    req.path === '/health' ||
    req.path.startsWith('/auth') ||
    req.path.startsWith('/bvp/init') ||
    req.path === '/init'
  ) {
    return next();
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, getJwtSecret());
    req.user = decoded;
    next();
  } catch {
    return res.status(401).json({ error: 'Unauthorized: Token expired or invalid' });
  }
};
