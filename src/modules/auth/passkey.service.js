const axios = require("axios");
const crypto = require("crypto");
const admin = require("firebase-admin");

const { auth, db } = require("../../config/firebase");
const env = require("../../config/env");
const AppError = require("../../shared/errors/AppError");
const logger = require("../../shared/utils/logger");

const CHALLENGE_COLLECTION = "passkeyChallenges";
const CHALLENGE_MAX_AGE_MS = 5 * 60 * 1000;
const PASSKEY_TIMEOUT_MS = 60 * 1000;
const SUPPORTED_ALGORITHM_IDS = [-7, -257];

let webAuthnModulePromise;

const getWebAuthn = () => {
  if (!webAuthnModulePromise) webAuthnModulePromise = import("@simplewebauthn/server");
  return webAuthnModulePromise;
};

const getWebAuthnConfig = () => {
  const origin = new URL(env.WEBAUTHN_ORIGIN || env.FRONTEND_URL).origin;
  const rpID = env.WEBAUTHN_RP_ID || new URL(origin).hostname;
  return { origin, rpID, rpName: "CineSorte" };
};

const createChallenge = async ({ challenge, purpose, uid = null }) => {
  const challengeId = crypto.randomBytes(32).toString("base64url");
  await db.collection(CHALLENGE_COLLECTION).doc(challengeId).set({
    challenge,
    purpose,
    uid,
    createdAt: admin.firestore.Timestamp.now(),
    expiresAt: admin.firestore.Timestamp.fromMillis(Date.now() + CHALLENGE_MAX_AGE_MS),
  });
  return challengeId;
};

const consumeChallenge = async ({ challengeId, purpose, uid }) => {
  if (!challengeId) throw new AppError("Desafio de passkey ausente.", 400);

  const challengeRef = db.collection(CHALLENGE_COLLECTION).doc(challengeId);
  let challengeData = null;

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(challengeRef);
    if (!snapshot.exists) return;

    const data = snapshot.data() || {};
    transaction.delete(challengeRef);

    const expiresAt = data.expiresAt?.toMillis?.() || 0;
    const uidMatches = uid === undefined || data.uid === uid;
    if (data.purpose === purpose && uidMatches && expiresAt > Date.now()) {
      challengeData = data;
    }
  });

  if (!challengeData) {
    throw new AppError("Este pedido de passkey expirou. Tente novamente.", 400);
  }

  return challengeData;
};

const serializePasskey = (doc) => {
  const data = doc.data() || {};
  return {
    id: doc.id,
    name: data.name || "Passkey",
    deviceType: data.deviceType || null,
    backedUp: Boolean(data.backedUp),
    transports: data.transports || [],
    createdAt: data.createdAt?.toDate?.()?.toISOString() || null,
    lastUsedAt: data.lastUsedAt?.toDate?.()?.toISOString() || null,
  };
};

const listPasskeys = async (uid) => {
  const snapshot = await db.collection("users").doc(uid).collection("passkeys").get();
  return snapshot.docs
    .map(serializePasskey)
    .sort((left, right) => new Date(right.createdAt || 0) - new Date(left.createdAt || 0));
};

const beginRegistration = async (uid) => {
  const userRef = db.collection("users").doc(uid);
  const [userSnapshot, passkeys] = await Promise.all([
    userRef.get(),
    userRef.collection("passkeys").get(),
  ]);

  if (!userSnapshot.exists) throw new AppError("Usuário não encontrado.", 404);

  const user = userSnapshot.data() || {};
  const { generateRegistrationOptions } = await getWebAuthn();
  const { rpID, rpName } = getWebAuthnConfig();
  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userID: crypto.createHash("sha256").update(uid).digest(),
    userName: user.email || user.username || uid,
    userDisplayName: user.name || user.username || "Usuário CineSorte",
    timeout: PASSKEY_TIMEOUT_MS,
    attestationType: "none",
    excludeCredentials: passkeys.docs.map((doc) => ({
      id: doc.id,
      transports: doc.data()?.transports || [],
    })),
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "required",
    },
    preferredAuthenticatorType: "localDevice",
    supportedAlgorithmIDs: SUPPORTED_ALGORITHM_IDS,
  });

  const challengeId = await createChallenge({
    challenge: options.challenge,
    purpose: "registration",
    uid,
  });

  return { challengeId, options };
};

const finishRegistration = async ({ uid, challengeId, response, name }) => {
  const challenge = await consumeChallenge({ challengeId, purpose: "registration", uid });
  const { verifyRegistrationResponse } = await getWebAuthn();
  const { origin, rpID } = getWebAuthnConfig();

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserPresence: true,
      requireUserVerification: true,
      supportedAlgorithmIDs: SUPPORTED_ALGORITHM_IDS,
    });
  } catch (error) {
    logger.warn("passkey_registration_verification_failed", {
      uid,
      message: error?.message || "unknown",
    });
    throw new AppError("Não foi possível validar esta passkey.", 400);
  }

  if (!verification.verified || !verification.registrationInfo) {
    throw new AppError("Não foi possível validar esta passkey.", 400);
  }

  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  const passkeyRef = db.collection("users").doc(uid).collection("passkeys").doc(credential.id);
  const existing = await passkeyRef.get();
  if (existing.exists) throw new AppError("Esta passkey já está vinculada à sua conta.", 409);

  await passkeyRef.set({
    name: String(name || "Passkey deste dispositivo").trim().slice(0, 60),
    publicKey: Buffer.from(credential.publicKey).toString("base64url"),
    counter: credential.counter,
    transports: credential.transports || response?.response?.transports || [],
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
    createdAt: admin.firestore.Timestamp.now(),
    lastUsedAt: null,
  });

  return serializePasskey(await passkeyRef.get());
};

const beginAuthentication = async (email) => {
  const normalizedEmail = String(email || "").trim().toLowerCase();
  let userDoc = null;
  try {
    const authUser = await auth.getUserByEmail(normalizedEmail);
    const candidate = await db.collection("users").doc(authUser.uid).get();
    if (candidate.exists) userDoc = candidate;
  } catch (error) {
    if (error?.code !== "auth/user-not-found") {
      logger.warn("passkey_user_lookup_failed", { message: error?.message || "unknown" });
    }
  }
  const passkeys = userDoc
    ? await userDoc.ref.collection("passkeys").get()
    : null;

  const credentials = passkeys?.docs?.length
    ? passkeys.docs.map((doc) => ({ id: doc.id, transports: doc.data()?.transports || [] }))
    : [{ id: crypto.randomBytes(32).toString("base64url"), transports: ["internal"] }];

  const { generateAuthenticationOptions } = await getWebAuthn();
  const { rpID } = getWebAuthnConfig();
  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials: credentials,
    timeout: PASSKEY_TIMEOUT_MS,
    userVerification: "required",
  });
  const challengeId = await createChallenge({
    challenge: options.challenge,
    purpose: "authentication",
    uid: passkeys?.docs?.length ? userDoc.id : null,
  });

  return { challengeId, options };
};

const finishAuthentication = async ({ challengeId, response }) => {
  const challenge = await consumeChallenge({
    challengeId,
    purpose: "authentication",
    uid: undefined,
  });

  if (!challenge.uid) throw new AppError("Não foi possível entrar com esta passkey.", 401);

  const passkeyRef = db
    .collection("users")
    .doc(challenge.uid)
    .collection("passkeys")
    .doc(String(response?.id || ""));
  const passkeySnapshot = await passkeyRef.get();
  if (!passkeySnapshot.exists) throw new AppError("Não foi possível entrar com esta passkey.", 401);

  const storedPasskey = passkeySnapshot.data() || {};
  const { verifyAuthenticationResponse } = await getWebAuthn();
  const { origin, rpID } = getWebAuthnConfig();

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: passkeySnapshot.id,
        publicKey: Buffer.from(storedPasskey.publicKey, "base64url"),
        counter: Number(storedPasskey.counter || 0),
        transports: storedPasskey.transports || [],
      },
    });
  } catch (error) {
    logger.warn("passkey_authentication_verification_failed", {
      uid: challenge.uid,
      message: error?.message || "unknown",
    });
    throw new AppError("Não foi possível entrar com esta passkey.", 401);
  }

  if (!verification.verified) throw new AppError("Não foi possível entrar com esta passkey.", 401);

  await db.runTransaction(async (transaction) => {
    const freshSnapshot = await transaction.get(passkeyRef);
    if (!freshSnapshot.exists || Number(freshSnapshot.data()?.counter || 0) !== Number(storedPasskey.counter || 0)) {
      throw new AppError("Esta passkey já foi usada em outra tentativa. Tente novamente.", 409);
    }
    transaction.update(passkeyRef, {
      counter: verification.authenticationInfo.newCounter,
      deviceType: verification.authenticationInfo.credentialDeviceType,
      backedUp: verification.authenticationInfo.credentialBackedUp,
      lastUsedAt: admin.firestore.Timestamp.now(),
    });
  });

  return challenge.uid;
};

const createFirebaseIdToken = async (uid) => {
  const customToken = await auth.createCustomToken(uid);
  const response = await axios.post(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${env.FIREBASE_WEB_API_KEY}`,
    { token: customToken, returnSecureToken: true }
  );
  return response.data.idToken;
};

const removePasskey = async (uid, passkeyId) => {
  const ref = db.collection("users").doc(uid).collection("passkeys").doc(passkeyId);
  const snapshot = await ref.get();
  if (!snapshot.exists) throw new AppError("Passkey não encontrada.", 404);
  await ref.delete();
};

module.exports = {
  beginAuthentication,
  beginRegistration,
  createFirebaseIdToken,
  finishAuthentication,
  finishRegistration,
  getWebAuthnConfig,
  listPasskeys,
  removePasskey,
};
