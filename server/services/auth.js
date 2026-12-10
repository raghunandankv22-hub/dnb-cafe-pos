import crypto from 'node:crypto';

const TOKEN_SECRET = process.env.POS_TOKEN_SECRET || 'billpulse-local-secret-key-change-in-prod';
const PIN_SALT = 'billpulse-pin-salt-v1';

export function hashPin(pin) {
  return crypto.createHash('sha256').update(`${PIN_SALT}:${String(pin)}`).digest('hex');
}

export function signToken(user) {
  const payload = {
    id: user.id,
    name: user.name,
    role: user.role,
    exp: Date.now() + 12 * 60 * 60 * 1000, // 12 hours
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function authenticateStaff(db, pin) {
  if (!pin) throw new Error('PIN is required');
  const hashed = hashPin(pin);
  const user = await db.get('SELECT id, name, role, is_active FROM staff_users WHERE pin_hash = ?', [hashed]);
  if (!user || !user.is_active) {
    throw new Error('Invalid or inactive Staff PIN');
  }
  const token = signToken(user);
  return {
    token,
    user: { id: user.id, name: user.name, role: user.role },
  };
}

export function requireAuth(allowedRoles = null) {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    const token = bearer || (typeof req.query?.token === 'string' ? req.query.token : null);
    const user = verifyToken(token);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required. Please enter Staff PIN.' });
    }
    if (allowedRoles && !allowedRoles.includes(user.role)) {
      return res.status(403).json({ error: `Access denied for role ${user.role}` });
    }
    req.user = user;
    next();
  };
}
