const express = require("express");
const { verifyToken } = require("../../shared/middleware/auth");
const { db } = require("../../config/firebase");
const controller = require("./watchProgress.controller");
const listController = require("../lists/list.controller");
const reviewController = require("../social/reviews/review.controller");
const { extensionPairingLimiter } = require("../../shared/middleware/security");
const validate = require("../../shared/middleware/validate");
const catchAsync = require("../../shared/utils/catchAsync");
const {
  addToListSchema,
  reviewSchema,
} = require("../../shared/validation/schemas");
const router = express.Router();

const attachExtensionUser = (req, res, next) => {
  req.user = { uid: req.extensionUser.uid };
  next();
};

const selectOwnLists = (req, res, next) => {
  req.params = { ...req.params, username: "me" };
  next();
};

const upsertExtensionReview = catchAsync(async (req, res, next) => {
  const mediaId = String(req.body.mediaId);
  const existing = await db
    .collection("reviews")
    .where("userId", "==", req.user.uid)
    .where("mediaId", "==", mediaId)
    .limit(1)
    .get();
  if (existing.empty) return reviewController.addReview(req, res, next);
  const review = existing.docs[0];
  req.params = { ...req.params, reviewId: review.id };
  req.body = {
    text: req.body.text ?? review.data().text ?? "",
    rating: req.body.rating,
  };
  return reviewController.updateReview(req, res, next);
});

router.post("/pairing-codes", verifyToken, controller.createPairingCode);
router.post("/pairing/exchange", extensionPairingLimiter, controller.exchangePairingCode);
router.put("/", controller.verifyExtensionToken, controller.upsertProgress);
router.delete("/", controller.verifyExtensionToken, controller.removeExtensionProgress);
router.delete("/token/current", controller.verifyExtensionToken, controller.revokeExtensionToken);
router.get("/token/current", controller.verifyExtensionToken, controller.getCurrentExtensionSession);
router.get("/token/progress", controller.verifyExtensionToken, controller.listExtensionProgress);
router.get(
  "/token/library-reminders",
  controller.verifyExtensionToken,
  controller.listExtensionLibraryReminders,
);
router.get(
  "/token/lists",
  controller.verifyExtensionToken,
  attachExtensionUser,
  selectOwnLists,
  listController.getUserLists,
);
router.post(
  "/token/lists/add",
  controller.verifyExtensionToken,
  attachExtensionUser,
  validate(addToListSchema),
  listController.addMediaToList,
);
router.post(
  "/token/reviews",
  controller.verifyExtensionToken,
  attachExtensionUser,
  validate(reviewSchema),
  upsertExtensionReview,
);
router.get("/", verifyToken, controller.listProgress);
router.get("/extension/status", verifyToken, controller.getExtensionStatus);
router.delete("/:id", verifyToken, controller.deleteProgress);
module.exports = router;
