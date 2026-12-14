const admin = require("firebase-admin");

const { auth, db } = require("../../config/firebase");
const {
  AUTH_COOKIE_NAME,
  LEGACY_AUTH_COOKIE_NAME,
  SESSION_MAX_AGE_MS,
  sessionCookieOptions,
} = require("../../config/cookies");
const AppError = require("../../shared/errors/AppError");
const catchAsync = require("../../shared/utils/catchAsync");
const logger = require("../../shared/utils/logger");
const passkeyService = require("./passkey.service");

const setNoStore = (res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
  res.set("Pragma", "no-cache");
  res.set("Expires", "0");
};

const getDefaultPasskeyName = (req) => {
  const userAgent = req.headers["user-agent"] || "";
  if (/Windows/i.test(userAgent)) return "Windows Hello";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "Passkey do iPhone ou iPad";
  if (/Mac OS X|Macintosh/i.test(userAgent)) return "Touch ID ou passkey do Mac";
  if (/Android/i.test(userAgent)) return "Passkey do Android";
  return "Passkey deste dispositivo";
};

const recordPasskeyEvent = async (req, uid, event, metadata = {}) => {
  try {
    await db.collection("users").doc(uid).collection("security_events").add({
      event,
      provider: "passkey",
      ip: req.ip || "unknown",
      userAgent: req.headers["user-agent"] || "unknown",
      device: /Mobile|Android|iPhone|iPad/i.test(req.headers["user-agent"] || "") ? "Celular" : "Computador",
      browser: /Edg\//i.test(req.headers["user-agent"] || "")
        ? "Microsoft Edge"
        : /Chrome\//i.test(req.headers["user-agent"] || "")
          ? "Google Chrome"
          : /Firefox\//i.test(req.headers["user-agent"] || "")
            ? "Firefox"
            : /Safari\//i.test(req.headers["user-agent"] || "")
              ? "Safari"
              : "Navegador desconhecido",
      os: /Windows/i.test(req.headers["user-agent"] || "")
        ? "Windows"
        : /Mac OS X|Macintosh/i.test(req.headers["user-agent"] || "")
          ? "macOS"
          : /Android/i.test(req.headers["user-agent"] || "")
            ? "Android"
            : /iPhone|iPad|iPod/i.test(req.headers["user-agent"] || "")
              ? "iOS"
              : "Sistema desconhecido",
      createdAt: admin.firestore.Timestamp.now(),
      ...metadata,
    });
  } catch (error) {
    logger.warn("passkey_security_event_failed", {
      uid,
      event,
      message: error?.message || "unknown",
    });
  }
};

exports.beginRegistration = catchAsync(async (req, res) => {
  const result = await passkeyService.beginRegistration(req.user.uid);
  setNoStore(res);
  res.status(200).json(result);
});

exports.finishRegistration = catchAsync(async (req, res) => {
  const passkey = await passkeyService.finishRegistration({
    uid: req.user.uid,
    challengeId: req.body.challengeId,
    response: req.body.response,
    name: req.body.name || getDefaultPasskeyName(req),
  });

  await recordPasskeyEvent(req, req.user.uid, "passkey_added", { passkeyId: passkey.id });
  setNoStore(res);
  res.status(201).json({ passkey, message: "Passkey adicionada com sucesso." });
});

exports.listPasskeys = catchAsync(async (req, res) => {
  const passkeys = await passkeyService.listPasskeys(req.user.uid);
  setNoStore(res);
  res.status(200).json({ passkeys });
});

exports.removePasskey = catchAsync(async (req, res) => {
  if (!/^[A-Za-z0-9_-]{20,1500}$/.test(req.params.passkeyId || "")) {
    throw new AppError("Passkey inválida.", 400);
  }
  await passkeyService.removePasskey(req.user.uid, req.params.passkeyId);
  await recordPasskeyEvent(req, req.user.uid, "passkey_removed", {
    passkeyId: req.params.passkeyId,
  });
  setNoStore(res);
  res.status(200).json({ message: "Passkey removida." });
});

exports.beginAuthentication = catchAsync(async (req, res) => {
  const result = await passkeyService.beginAuthentication(req.body.email);
  setNoStore(res);
  res.status(200).json(result);
});

exports.finishAuthentication = catchAsync(async (req, res) => {
  const uid = await passkeyService.finishAuthentication({
    challengeId: req.body.challengeId,
    response: req.body.response,
  });

  const [authUser, userSnapshot] = await Promise.all([
    auth.getUser(uid),
    db.collection("users").doc(uid).get(),
  ]);
  if (!authUser.emailVerified) throw new AppError("Verifique seu email antes de entrar.", 403);
  if (!userSnapshot.exists) throw new AppError("Usuário não encontrado.", 404);

  const idToken = await passkeyService.createFirebaseIdToken(uid);
  const sessionCookie = await auth.createSessionCookie(idToken, { expiresIn: SESSION_MAX_AGE_MS });
  res.cookie(AUTH_COOKIE_NAME, sessionCookie, sessionCookieOptions);
  if (AUTH_COOKIE_NAME !== LEGACY_AUTH_COOKIE_NAME) {
    res.clearCookie(LEGACY_AUTH_COOKIE_NAME, sessionCookieOptions);
  }

  const user = userSnapshot.data() || {};
  await recordPasskeyEvent(req, uid, "passkey_login", {
    email: authUser.email || user.email || null,
    username: user.username || null,
  });
  logger.info("auth_event", {
    event: "passkey_login",
    uid,
    ip: req.ip || "unknown",
    userAgent: req.headers["user-agent"] || "unknown",
  });

  setNoStore(res);
  res.status(200).json({
    uid,
    username: user.username,
    photoURL: user.photoURL,
    name: user.name,
    termsVersion: user.termsVersion,
  });
});
