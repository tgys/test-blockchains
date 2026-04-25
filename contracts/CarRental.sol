// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

contract CarRental {

    address public owner;
    address public authorizedBackend;

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    modifier onlyBackend() {
        require(msg.sender == authorizedBackend, "Not authorized: backend only");
        _;
    }

    struct Reservation {
        address renter;
        string carType;
        uint256 pickUpDate;
        uint256 dropOffDate;
        bool confirmed;
    }

    Reservation[] public reservations;
    uint256 public reservationCount;
    mapping(address => uint256[]) private _renterReservationIds;

    event CarBooked(
        uint256 indexed reservationId,
        address indexed renter,
        string carType,
        uint256 pickUpDate,
        uint256 dropOffDate
    );
    event ReservationConfirmed(uint256 indexed reservationId);
    event ReservationCanceled(uint256 indexed reservationId);
    event BackendAuthorized(address indexed backend);

    constructor(address _authorizedBackend) {
        owner = msg.sender;
        authorizedBackend = _authorizedBackend;
        reservationCount = 0;
        emit BackendAuthorized(_authorizedBackend);
    }

    function setAuthorizedBackend(address _backend) external onlyOwner {
        authorizedBackend = _backend;
        emit BackendAuthorized(_backend);
    }

    function bookCar(
        address _renter,
        string memory _carType,
        uint256 _pickUpDate,
        uint256 _dropOffDate
    ) external onlyBackend {
        uint256 newId = reservations.length;
        reservations.push(Reservation(_renter, _carType, _pickUpDate, _dropOffDate, false));
        reservationCount++;
        _renterReservationIds[_renter].push(newId);
        emit CarBooked(newId, _renter, _carType, _pickUpDate, _dropOffDate);
    }

    function confirmReservation(uint256 _reservationId) external onlyBackend {
        require(_reservationId < reservationCount, "Invalid reservation ID");
        require(reservations[_reservationId].renter != address(0), "Reservation does not exist");
        require(!reservations[_reservationId].confirmed, "Already confirmed");
        reservations[_reservationId].confirmed = true;
        emit ReservationConfirmed(_reservationId);
    }

    function cancelReservation(uint256 _reservationId) external onlyBackend {
        require(_reservationId < reservationCount, "Invalid reservation ID");
        delete reservations[_reservationId];
        emit ReservationCanceled(_reservationId);
    }

    function getReservation(uint256 _reservationId)
        external
        view
        returns (address renter, string memory carType, uint256 pickUpDate, uint256 dropOffDate, bool confirmed)
    {
        require(_reservationId < reservationCount, "Invalid reservation ID");
        Reservation storage r = reservations[_reservationId];
        return (r.renter, r.carType, r.pickUpDate, r.dropOffDate, r.confirmed);
    }

    /// @notice All reservation IDs for a renter that still exist on-chain (not cancelled / deleted slot).
    function getReservationIds(address renter) external view returns (uint256[] memory) {
        uint256[] storage ids = _renterReservationIds[renter];
        uint256 n = ids.length;
        uint256 valid;
        for (uint256 i = 0; i < n; i++) {
            uint256 id = ids[i];
            if (id < reservations.length && reservations[id].renter != address(0)) {
                valid++;
            }
        }
        uint256[] memory out = new uint256[](valid);
        uint256 j;
        for (uint256 i = 0; i < n; i++) {
            uint256 id = ids[i];
            if (id < reservations.length && reservations[id].renter != address(0)) {
                out[j++] = id;
            }
        }
        return out;
    }

    /// @notice Sum of rental durations in whole days for all non-cancelled reservations (slots with a renter).
    function getTotalRentalDays() external view returns (uint256) {
        uint256 total;
        for (uint256 i = 0; i < reservationCount; i++) {
            if (reservations[i].renter != address(0)) {
                uint256 start = reservations[i].pickUpDate;
                uint256 end = reservations[i].dropOffDate;
                if (end > start) {
                    total += (end - start) / 1 days;
                }
            }
        }
        return total;
    }
}
