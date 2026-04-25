const router = require("express").Router();
const { ethers } = require("ethers");
const blockchainService = require("../services/blockchainService");
const db = require("../models/db");
const { successResponse, errorResponse, isValidEthAddress } = require("../utils/helpers");

// GET /api/blockchain/status - network connection status
router.get("/status", async (req, res) => {
  const status = await blockchainService.checkConnection();
  return successResponse(res, status);
});

// GET /api/blockchain/reservations - all reservations from chain
router.get("/reservations", async (req, res) => {
  try {
    const reservations = await blockchainService.getAllReservationsFromChain();
    return successResponse(res, { count: reservations.length, reservations });
  } catch (err) {
    return errorResponse(res, err.message, 500);
  }
});

// GET /api/blockchain/stats/total-days — cumulative whole-day rental span for active (non-empty) slots
router.get("/stats/total-days", async (req, res) => {
  try {
    const cumulativeRentalDays = await blockchainService.getTotalRentalDays();
    return successResponse(res, { cumulativeRentalDays });
  } catch (err) {
    return errorResponse(res, err.message, 500);
  }
});

// GET /api/blockchain/renter/:address/reservations — on-chain reservation IDs for a renter
router.get("/renter/:address/reservations", async (req, res) => {
  const { address } = req.params;
  if (!isValidEthAddress(address)) return errorResponse(res, "Invalid Ethereum address", 422);
  try {
    const checksum = ethers.utils.getAddress(address);
    const ids = await blockchainService.getRenterReservationIds(checksum);
    return successResponse(res, ids);
  } catch (err) {
    return errorResponse(res, err.message, 500);
  }
});

// GET /api/blockchain/reservations/:id — Minted-style summary: chainReservationId + confirmed
router.get("/reservations/:id", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return errorResponse(res, "Invalid reservation id", 400);
    const r = await blockchainService.getReservationFromChain(id);
    if (!r.renter || r.renter === ethers.constants.AddressZero) {
      return errorResponse(res, "Reservation not found on blockchain", 404);
    }
    return successResponse(res, {
      chainReservationId: String(id),
      confirmed: r.confirmed === true,
    });
  } catch (err) {
    return errorResponse(res, err.message, 404);
  }
});

// GET /api/blockchain/balance/:address - wallet ETH balance
router.get("/balance/:address", async (req, res) => {
  const { address } = req.params;
  if (!isValidEthAddress(address)) return errorResponse(res, "Invalid Ethereum address", 422);
  try {
    const balance = await blockchainService.getWalletBalance(address);
    return successResponse(res, { address, balanceEth: balance });
  } catch (err) {
    return errorResponse(res, err.message, 500);
  }
});

// GET /api/blockchain/tx/:hash - transaction details
router.get("/tx/:hash", async (req, res) => {
  try {
    const details = await blockchainService.getTransactionDetails(req.params.hash);
    return successResponse(res, details);
  } catch (err) {
    return errorResponse(res, err.message, 404);
  }
});

// GET /api/blockchain/events - all saved contract events
router.get("/events", (req, res) => {
  const events = db.getEvents();
  return successResponse(res, { count: events.length, events });
});

// GET /api/blockchain/count - total reservation count from chain
router.get("/count", async (req, res) => {
  try {
    const count = await blockchainService.getReservationCount();
    return successResponse(res, { reservationCount: count });
  } catch (err) {
    return errorResponse(res, err.message, 500);
  }
});

module.exports = router;
