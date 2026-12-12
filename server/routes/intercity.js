import express from "express";
import {
  createIntercityTrip,
  payIntercityTrip,
  listMyIntercityTrips,
  getIntercityTrip,
  cancelMyIntercityTrip,
  getRiderIntercityTrips,
  setRiderIntercityOptIn,
  claimIntercityTrip,
  releaseIntercityTrip,
  startIntercityTrip,
} from "../controllers/intercity.js";

const router = express.Router();

router.use((req, res, next) => {
  req.io = req.app.get("io");
  next();
});

// Driver
router.get("/rider/trips", getRiderIntercityTrips);
router.patch("/rider/opt-in", setRiderIntercityOptIn);
router.post("/:id/claim", claimIntercityTrip);
router.post("/:id/release", releaseIntercityTrip);
router.post("/:id/start", startIntercityTrip);

// Customer
router.post("/", createIntercityTrip);
router.get("/mine", listMyIntercityTrips);
router.post("/:id/pay", payIntercityTrip);
router.post("/:id/cancel", cancelMyIntercityTrip);
router.get("/:id", getIntercityTrip);

export default router;
