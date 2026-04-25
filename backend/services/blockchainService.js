const { ethers } = require("ethers");
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { RPC_URL, PRIVATE_KEY } = require("../config/config");
const logger = console;
const db = require("../models/db");

const ABI_PATH = path.resolve(__dirname, "../../src/ABI/abi.json");
const DEPLOYMENT_PATH = path.resolve(__dirname, "../data/deployment.json");
const CONTRACT_PATH = path.resolve(__dirname, "../../contracts/CarRental.sol");

let provider, signer, contract, contractAddress;

// ── Provider / Signer ─────────────────────────────────────────────────────────
function getProvider() {
  if (!provider) provider = new ethers.providers.JsonRpcProvider(RPC_URL);
  return provider;
}

function getSigner() {
  if (!signer) {
    if (!PRIVATE_KEY) throw new Error("PRIVATE_KEY not set in backend .env");
    signer = new ethers.Wallet(PRIVATE_KEY, getProvider());
  }
  return signer;
}

function getContract() {
  if (!contract) {
    if (!contractAddress) throw new Error("Contract not deployed yet");
    const abi = JSON.parse(fs.readFileSync(ABI_PATH, "utf-8"));
    // Always use signer so backend is the msg.sender for all calls
    contract = new ethers.Contract(contractAddress, abi, getSigner());
  }
  return contract;
}

// ── Auto Compile ──────────────────────────────────────────────────────────────
async function compileContract() {
  logger.info("Compiling CarRental.sol...");
  try {
    execSync("npx hardhat compile", { cwd: path.resolve(__dirname, "../../"), stdio: "pipe" });
    logger.info("Contract compiled successfully");

    // Copy fresh ABI from hardhat artifacts
    const artifactPath = path.resolve(
      __dirname, "../../artifacts/contracts/CarRental.sol/CarRental.json"
    );
    if (fs.existsSync(artifactPath)) {
      const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf-8"));
      fs.writeFileSync(ABI_PATH, JSON.stringify(artifact.abi, null, 2));
      logger.info("ABI updated from compiled artifact");
    }
  } catch (err) {
    logger.error("Compilation failed", { error: err.message });
    throw new Error("Contract compilation failed: " + err.message);
  }
}

// ── Auto Deploy ───────────────────────────────────────────────────────────────
async function deployContract() {
  logger.info("Deploying CarRental contract...");
  const backendAddress = getSigner().address;
  logger.info("Backend wallet (authorized signer):", { address: backendAddress });

  const abi = JSON.parse(fs.readFileSync(ABI_PATH, "utf-8"));

  // Get bytecode from artifact
  const artifactPath = path.resolve(
    __dirname, "../../artifacts/contracts/CarRental.sol/CarRental.json"
  );
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf-8"));

  const factory = new ethers.ContractFactory(abi, artifact.bytecode, getSigner());
  const deployed = await factory.deploy(backendAddress);
  await deployed.deployed();

  contractAddress = deployed.address;
  contract = null; // reset so getContract() picks up new address

  const network = await getProvider().getNetwork();
  const deployInfo = {
    contractAddress,
    authorizedBackend: backendAddress,
    deployedAt: new Date().toISOString(),
    network: network.name,
    chainId: network.chainId,
  };

  const dataDir = path.dirname(DEPLOYMENT_PATH);
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(DEPLOYMENT_PATH, JSON.stringify(deployInfo, null, 2));

  logger.info("Contract deployed", deployInfo);
  return deployInfo;
}

// ── Bootstrap: compile + deploy on startup ────────────────────────────────────
async function bootstrap() {
  // 1. Check blockchain node is reachable
  const status = await checkConnection();
  if (!status.connected) {
    throw new Error("Cannot reach blockchain node at " + RPC_URL + ". Run: npx hardhat node");
  }

  // 2. Compile
  await compileContract();

  // 3. Deploy fresh contract (backend is always the authorized signer)
  const info = await deployContract();

  // 4. Start event listeners
  startEventListener();

  return info;
}

// ── Connection Check ──────────────────────────────────────────────────────────
async function checkConnection() {
  try {
    const network = await getProvider().getNetwork();
    const blockNumber = await getProvider().getBlockNumber();
    return { connected: true, network: network.name, chainId: network.chainId, blockNumber };
  } catch (err) {
    return { connected: false, error: err.message };
  }
}

// ── Contract Calls (all go through backend signer) ────────────────────────────
async function getReservationCount() {
  return (await getContract().reservationCount()).toNumber();
}

async function getReservationFromChain(reservationId) {
  const r = await getContract().getReservation(reservationId);
  return {
    renter: r.renter,
    carType: r.carType,
    pickUpDate: r.pickUpDate.toNumber(),
    dropOffDate: r.dropOffDate.toNumber(),
    confirmed: r.confirmed,
  };
}

async function getAllReservationsFromChain() {
  const count = await getReservationCount();
  const results = [];
  for (let i = 0; i < count; i++) {
    try {
      const r = await getReservationFromChain(i);
      if (r.renter !== ethers.constants.AddressZero) results.push({ id: i, ...r });
    } catch (_) {}
  }
  return results;
}

function extractCarBookedReservationId(receipt, contract) {
  const contractLo = String(contract.address).toLowerCase();
  const ev = receipt.events?.find((e) => e.event === "CarBooked");
  if (ev && ev.args?.reservationId != null) {
    return ev.args.reservationId.toString();
  }
  const carBookedTopic = contract.interface.getEventTopic("CarBooked");
  for (const log of receipt.logs || []) {
    if (String(log.address).toLowerCase() !== contractLo) continue;
    try {
      const parsed = contract.interface.parseLog(log);
      if (parsed?.name === "CarBooked" && parsed.args?.reservationId != null) {
        return parsed.args.reservationId.toString();
      }
    } catch (_) {}
    if (log.topics[0] === carBookedTopic && log.topics[1] != null) {
      return ethers.BigNumber.from(log.topics[1]).toString();
    }
  }
  throw new Error(
    "CarBooked not found in receipt: check contract ABI and CONTRACT_ADDRESS"
  );
}

async function bookCarOnChain(renterAddress, carType, pickUpDate, dropOffDate) {
  const contract = getContract();
  const pickTs = Math.floor(new Date(pickUpDate).getTime() / 1000);
  const dropTs = Math.floor(new Date(dropOffDate).getTime() / 1000);
  const tx = await contract.bookCar(renterAddress, carType, pickTs, dropTs);
  const receipt = await tx.wait();
  const chainReservationId = extractCarBookedReservationId(receipt, contract);
  logger.info("bookCar tx confirmed", {
    txHash: receipt.transactionHash,
    chainReservationId,
  });
  return { receipt, chainReservationId, txHash: receipt.transactionHash };
}

async function getRenterReservationIds(renterAddress) {
  const ids = await getContract().getReservationIds(renterAddress);
  return ids.map((id) => id.toString());
}

async function getTotalRentalDays() {
  const v = await getContract().getTotalRentalDays();
  return v.toString();
}

async function confirmReservationOnChain(reservationId) {
  const tx = await getContract().confirmReservation(reservationId);
  const receipt = await tx.wait();
  logger.info("confirmReservation tx confirmed", { txHash: receipt.transactionHash });
  return receipt;
}

async function cancelReservationOnChain(reservationId) {
  const tx = await getContract().cancelReservation(reservationId);
  const receipt = await tx.wait();
  logger.info("cancelReservation tx confirmed", { txHash: receipt.transactionHash });
  return receipt;
}

async function getWalletBalance(address) {
  const bal = await getProvider().getBalance(address);
  return ethers.utils.formatEther(bal);
}

async function getTransactionDetails(txHash) {
  const tx = await getProvider().getTransaction(txHash);
  const receipt = await getProvider().getTransactionReceipt(txHash);
  return { tx, receipt };
}

function getDeploymentInfo() {
  if (!fs.existsSync(DEPLOYMENT_PATH)) return null;
  return JSON.parse(fs.readFileSync(DEPLOYMENT_PATH, "utf-8"));
}

async function getContractInfo() {
  const deployment = getDeploymentInfo();
  const status = await checkConnection();
  return {
    contractAddress: contractAddress || deployment?.contractAddress || null,
    deployedAt: deployment?.deployedAt || null,
    network: deployment?.network || null,
    chainId: deployment?.chainId || null,
    authorizedBackend: deployment?.authorizedBackend || null,
    ...status,
  };
}

// ── Event Listeners ───────────────────────────────────────────────────────────
function startEventListener() {
  const c = getContract();

  c.on("CarBooked", (reservationId, renter, carType, pickUpDate, dropOffDate, event) => {
    const data = {
      type: "CarBooked",
      reservationId: reservationId.toString(),
      renter,
      carType,
      pickUpDate: pickUpDate.toNumber(),
      dropOffDate: dropOffDate.toNumber(),
      txHash: event.transactionHash,
      blockNumber: event.blockNumber,
    };
    db.saveEvent(data);
    logger.info("Event: CarBooked", data);
  });

  c.on("ReservationConfirmed", (reservationId, event) => {
    const data = { type: "ReservationConfirmed", reservationId: reservationId.toNumber(), txHash: event.transactionHash, blockNumber: event.blockNumber };
    db.saveEvent(data);
    logger.info("Event: ReservationConfirmed", data);
  });

  c.on("ReservationCanceled", (reservationId, event) => {
    const data = { type: "ReservationCanceled", reservationId: reservationId.toNumber(), txHash: event.transactionHash, blockNumber: event.blockNumber };
    db.saveEvent(data);
    logger.info("Event: ReservationCanceled", data);
  });

  logger.info("Blockchain event listeners active");
}

module.exports = {
  bootstrap,
  checkConnection,
  getReservationCount,
  getReservationFromChain,
  getAllReservationsFromChain,
  bookCarOnChain,
  confirmReservationOnChain,
  cancelReservationOnChain,
  getWalletBalance,
  getTransactionDetails,
  getDeploymentInfo,
  getContractInfo,
  getContract,
  getSigner,
  getProvider,
  getRenterReservationIds,
  getTotalRentalDays,
  extractCarBookedReservationId,
};
