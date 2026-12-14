const express = require('express');
const router = express.Router();
const authController = require("./auth.controller");
const passkeyController = require("./passkey.controller");
const userController = require("../users/user.controller");
const { verifyToken } = require("../../shared/middleware/auth");
const { authLimiter, passkeyAuthLimiter, registerLimiter, verificationEmailLimiter, passwordResetLimiter } = require("../../shared/middleware/security");
const validate = require("../../shared/middleware/validate");
const {
  registerSchema,
  loginSchema,
  passkeyAuthenticationOptionsSchema,
  passkeyCeremonySchema,
  resendVerificationEmailSchema,
  resetPasswordSchema,
  changeEmailSchema,
  verifyCurrentPasswordSchema,
  confirmEmailChangeSchema,
  changePasswordSchema,
  linkGoogleSchema,
  linkPasswordSchema,
  profileSchema,
} = require("../../shared/validation/schemas");

router.post('/register', registerLimiter, validate(registerSchema), authController.register);
router.post('/login', authLimiter, validate(loginSchema), authController.login);
router.post('/passkeys/authentication/options', passkeyAuthLimiter, validate(passkeyAuthenticationOptionsSchema), passkeyController.beginAuthentication);
router.post('/passkeys/authentication/verify', passkeyAuthLimiter, validate(passkeyCeremonySchema), passkeyController.finishAuthentication);
router.post('/passkeys/registration/options', verifyToken, passkeyController.beginRegistration);
router.post('/passkeys/registration/verify', verifyToken, validate(passkeyCeremonySchema), passkeyController.finishRegistration);
router.get('/passkeys', verifyToken, passkeyController.listPasskeys);
router.delete('/passkeys/:passkeyId', verifyToken, passkeyController.removePasskey);
router.post(
  '/resend-verification-email',
  verificationEmailLimiter,
  validate(resendVerificationEmailSchema),
  authController.resendVerificationEmail
);
router.post('/auth/google', authLimiter, authController.googleAuth);
router.post('/logout', authController.logout);
router.get('/me', verifyToken, authController.getMe);
router.get('/security', verifyToken, authController.getSecurityOverview);
router.delete('/security/extensions/:tokenId', verifyToken, authController.revokeExtensionDevice);
router.post('/security/verify-password', verifyToken, validate(verifyCurrentPasswordSchema), authController.verifyCurrentPassword);
router.post('/security/change-email', verifyToken, validate(changeEmailSchema), authController.requestEmailChange);
router.post('/security/confirm-email-change', validate(confirmEmailChangeSchema), authController.confirmEmailChange);
router.post('/security/change-password', verifyToken, validate(changePasswordSchema), authController.changePassword);
router.post('/security/link-google', verifyToken, validate(linkGoogleSchema), authController.linkGoogleAccount);
router.post('/security/link-password', verifyToken, validate(linkPasswordSchema), authController.linkPasswordAccount);
router.put('/me', verifyToken, validate(profileSchema), authController.updateProfile);
router.post('/me/delete-request', verifyToken, authController.requestAccountDeletion);
router.delete('/me', verifyToken, authController.deleteAccount);
router.get('/profile/:username', verifyToken, authController.getPublicProfile);
router.get('/search', verifyToken, userController.searchUsers);
router.post('/reset-password', passwordResetLimiter, validate(resetPasswordSchema), authController.resetPassword);
module.exports = router;
