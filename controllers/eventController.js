const mongoose = require("mongoose");
const Event = require("../models/Event.js");

const EventExpenditure = require("../models/EventExpenditure");
const EventClosingDocument = require("../models/EventClosingDocumentSchema.js");
const Feedback = require("../models/Feedback");
const {
  getAvailableRooms,
} = require("../utils/accommodationAvailabilityService");
const {
  getVenueAvailability,
  validateVenueAvailability,
} = require("../utils/venueAvailabilityService");
const EventRequirement = require("../models/EventType.js");
const {
  notifyEventCreation,
  notifyHODApproval,
  notifyAdminApproval,
  notifyDepartmentHeads,
  notifyEventRejection,
  notifyEventClosure,
} = require("../utils/eventNotifications.js");
// const { restoreTransportInventory } = require("../utils/transport.js");
require("dotenv").config();
const { allocateDefaultMediaStaff } = require("../utils/mediaStaffAllocation");
// const {
//   handleTransportSubmission,
// } = require("../utils/transportSubmissionHandler.js");



const assignIQACNumber = require("../utils/assignIQACNumber");

const deepParse = (data) => {
  if (typeof data === "string") {
    try {
      return deepParse(JSON.parse(data));
    } catch {
      return data;
    }
  }

  if (Array.isArray(data)) {
    return data.map(deepParse);
  }

  if (typeof data === "object" && data !== null) {
    const result = {};
    for (const key in data) {
      result[key] = deepParse(data[key]);
    }
    return result;
  }

  return data;
};
const fixArrays = (data) => {
  if (!data) return data;

  // transport
  if (data.transportDetails?.transports) {
    data.transportDetails.transports.forEach((t) => {
      if (typeof t.vehicles === "string") {
        t.vehicles = JSON.parse(t.vehicles);
      }
      if (typeof t.guests === "string") {
        t.guests = JSON.parse(t.guests);
      }
    });
  }

  // refreshment
  if (data.refreshmentDetails?.refreshments) {
    data.refreshmentDetails.refreshments.forEach((r) => {
      if (typeof r.foodTypes === "string") {
        r.foodTypes = JSON.parse(r.foodTypes);
      }
    });
  }

  // accommodation
  if (data.accommodationDetails?.accommodations) {
    data.accommodationDetails.accommodations.forEach((a) => {
      if (typeof a.guests === "string") {
        a.guests = JSON.parse(a.guests);
      }
      if (typeof a.roomOccupancy === "string") {
        a.roomOccupancy = JSON.parse(a.roomOccupancy);
      }
      if (typeof a.roomCategory === "string") {
        a.roomCategory = JSON.parse(a.roomCategory);
      }
      if (typeof a.dineInCounts === "string") {
        a.dineInCounts = JSON.parse(a.dineInCounts);
      }
    });
  }

  // purchase
  if (data.purchaseDetails?.purchases) {
    data.purchaseDetails.purchases.forEach((p) => {
      if (typeof p.requirementNeeded === "string") {
        p.requirementNeeded = JSON.parse(p.requirementNeeded);
      }

      // Parse giftItems if sent as strings
      ["students", "guests"].forEach((category) => {
        if (p[category]?.giftItems) {
          if (typeof p[category].giftItems === "string") {
            p[category].giftItems = JSON.parse(p[category].giftItems);
          }

          if (Array.isArray(p[category].giftItems)) {
            p[category].giftItems.forEach((item) => {
              if (typeof item.trophy === "string") {
                item.trophy = JSON.parse(item.trophy);
              }
              if (typeof item.voucher === "string") {
                item.voucher = JSON.parse(item.voucher);
              }
            });
          }
        }
      });
    });
  }

  // media
  if (data.mediaRequirementDetails?.mediaRequirements) {
    data.mediaRequirementDetails.mediaRequirements.forEach((m) => {
      if (typeof m.poster?.sizes === "string") {
        m.poster.sizes = JSON.parse(m.poster.sizes);
      }
    });
  }

  // externalTransport
  if (data.externalTransportDetails?.externalTransports) {
    data.externalTransportDetails.externalTransports.forEach((t) => {
      if (typeof t.passengers === "string") {
        t.passengers = JSON.parse(t.passengers);
      }
    });
  }

  // internalStudentsBreakdown (nested inside requestDetails.eventDetails)
  const eventDetails = data.requestDetails?.eventDetails;
  if (eventDetails) {
    if (typeof eventDetails.internalStudentsBreakdown === "string") {
      eventDetails.internalStudentsBreakdown = JSON.parse(
        eventDetails.internalStudentsBreakdown,
      );
    }
    if (Array.isArray(eventDetails.internalStudentsBreakdown)) {
      eventDetails.internalStudentsBreakdown.forEach((yearEntry) => {
        if (typeof yearEntry.departments === "string") {
          yearEntry.departments = JSON.parse(yearEntry.departments);
        }
        if (Array.isArray(yearEntry.departments)) {
          yearEntry.departments.forEach((dept) => {
            if (typeof dept.sections === "string") {
              dept.sections = JSON.parse(dept.sections);
            }
          });
        }
      });
    }
  }

  return data;
};

/**
 * Validates internalStudentsBreakdown when "Internal Students" is a target audience.
 * Throws a ValidationError if breakdown data is missing or malformed.
 */
const validateInternalStudentsBreakdown = (eventData) => {
  const eventDetails =
    eventData?.requestDetails?.eventDetails ||
    eventData?.eventDetails;

  if (!eventDetails) return;

  const targetAudience = eventDetails.targetAudience || [];
  if (!targetAudience.includes("Internal Students")) return;

  const breakdown = eventDetails.internalStudentsBreakdown;

  if (!Array.isArray(breakdown) || breakdown.length === 0) {
    const error = new Error(
      "internalStudentsBreakdown is required when target audience includes 'Internal Students'.",
    );
    error.name = "ValidationError";
    throw error;
  }

  for (const yearEntry of breakdown) {
    if (!yearEntry.year || typeof yearEntry.year !== "string") {
      const error = new Error(
        "Each entry in internalStudentsBreakdown must have a valid 'year' (e.g. '1st', '2nd', '3rd', '4th').",
      );
      error.name = "ValidationError";
      throw error;
    }

    if (!Array.isArray(yearEntry.departments) || yearEntry.departments.length === 0) {
      const error = new Error(
        `Year '${yearEntry.year}' must have at least one department in internalStudentsBreakdown.`,
      );
      error.name = "ValidationError";
      throw error;
    }

    for (const dept of yearEntry.departments) {
      if (!dept.department || typeof dept.department !== "string") {
        const error = new Error(
          `Each department entry for year '${yearEntry.year}' must have a valid 'department' name.`,
        );
        error.name = "ValidationError";
        throw error;
      }

      if (!Array.isArray(dept.sections) || dept.sections.length === 0) {
        const error = new Error(
          `Department '${dept.department}' in year '${yearEntry.year}' must have at least one section.`,
        );
        error.name = "ValidationError";
        throw error;
      }

      for (const sec of dept.sections) {
        if (!sec.section || typeof sec.section !== "string") {
          const error = new Error(
            `Each section in dept '${dept.department}' / year '${yearEntry.year}' must have a valid 'section' name.`,
          );
          error.name = "ValidationError";
          throw error;
        }
        if (typeof sec.count !== "number" || sec.count < 0) {
          const error = new Error(
            `Section '${sec.section}' in dept '${dept.department}' / year '${yearEntry.year}' must have a valid non-negative 'count'.`,
          );
          error.name = "ValidationError";
          throw error;
        }
      }
    }
  }
};

const VALID_STATUSES = new Set([
  "Draft",
  "Submitted",
  "HodApproved",
  "AdminApproved",
  "DepartmentReview",
  "FinalApproved",
  "Closed",
  "Rejected",
]);

const normalizeStatus = (payload) => {
  if (payload.status && VALID_STATUSES.has(payload.status)) {
    return payload.status;
  }

  if (payload.isSubmitted === true) {
    return "Submitted";
  }

  return undefined;
};

const normalizeFileReference = (file) => {
  if (!file) return null;

  return {
    url: file.path || file.secure_url || file.url || "",
    publicId: file.filename || file.public_id || file.publicId || "",
  };
};

const ensureObject = (value) => {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
};

const ensureArray = (value) => {
  return Array.isArray(value) ? value : [];
};

const mergeObjects = (target, source) => {
  const result = { ...ensureObject(target) };

  Object.keys(source || {}).forEach((key) => {
    const sourceValue = source[key];
    if (
      Array.isArray(sourceValue) ||
      sourceValue === null ||
      typeof sourceValue !== "object"
    ) {
      result[key] = sourceValue;
    } else {
      result[key] = mergeObjects(result[key], sourceValue);
    }
  });

  return result;
};

const ensureMediaRequirement = (mediaRequirementDetails) => {
  const details = ensureObject(mediaRequirementDetails);
  details.mediaRequirements = ensureArray(details.mediaRequirements);

  if (details.mediaRequirements.length === 0) {
    details.mediaRequirements.push({ poster: {}, video: {} });
  }

  const firstItem = ensureObject(details.mediaRequirements[0]);
  firstItem.poster = ensureObject(firstItem.poster);
  firstItem.video = ensureObject(firstItem.video);
  details.mediaRequirements[0] = firstItem;

  return details;
};

const applyUploadedFiles = (event, files) => {
  event.requestDetails = ensureObject(event.requestDetails);
  event.requestDetails.organizerDetails = ensureObject(
    event.requestDetails.organizerDetails,
  );
  if (files.principalApprovalDocument && files.principalApprovalDocument[0]) {
    event.requestDetails.organizerDetails.principalApprovalDocument =
      normalizeFileReference(files.principalApprovalDocument[0]);
  }
  if (files.previousEventDocumentation && files.previousEventDocumentation[0]) {
    event.requestDetails.organizerDetails.previousEventDocumentationDetails =
      normalizeFileReference(files.previousEventDocumentation[0]);
  }

  event.mediaRequirementDetails = ensureMediaRequirement(
    event.mediaRequirementDetails,
  );
  const mediaDetails = ensureObject(
    event.mediaRequirementDetails.mediaRequirements[0],
  );
  mediaDetails.poster = ensureObject(mediaDetails.poster);
  mediaDetails.video = ensureObject(mediaDetails.video);

  if (files.referencePosterFiles && files.referencePosterFiles.length > 0) {
    mediaDetails.poster.referencePosterFiles = ensureArray(
      mediaDetails.poster.referencePosterFiles,
    ).concat(
      files.referencePosterFiles.map(normalizeFileReference).filter(Boolean),
    );
  }

  if (
    files.referenceCertificateFiles &&
    files.referenceCertificateFiles.length > 0
  ) {
    mediaDetails.poster.referenceCertificateFiles = ensureArray(
      mediaDetails.poster.referenceCertificateFiles,
    ).concat(
      files.referenceCertificateFiles
        .map(normalizeFileReference)
        .filter(Boolean),
    );
  }

  if (files.referenceFiles && files.referenceFiles.length > 0) {
    mediaDetails.video.referenceFiles = ensureArray(
      mediaDetails.video.referenceFiles,
    ).concat(files.referenceFiles.map(normalizeFileReference).filter(Boolean));
  }

  event.mediaRequirementDetails.mediaRequirements[0] = mediaDetails;
};

const initializeDepartmentStatus = (details) => {
  if (!details.status) {
    details.status = {
      status: "Pending for Acknowledge",
      remarks: "",
      adminEditRemark: "",
      adminEditedAt: null,
    };
  }

  return details;
};

function resetDepartment(event, module, adminRemark) {
  const now = new Date();

  const moduleMap = {
    venue: "venueDetails",
    icts: "ictsDetails",
    audio: "audioDetails",
    transport: "transportDetails",
    refreshment: "refreshmentDetails",
    accommodation: "accommodationDetails",
    purchase: "purchaseDetails",
    externalTransport: "externalTransportDetails",
  };

  if (module === "media") {
    event.mediaRequirementDetails.mediaRequirements.forEach((media) => {
      if (media.poster) {
        media.poster.status = "Pending for Acknowledge";
        media.poster.remarks = ""; // NEW
        media.poster.adminEditRemark = adminRemark;
        media.poster.adminEditedAt = now;
      }

      if (media.video) {
        media.video.status = "Pending for Acknowledge";
        media.video.remarks = ""; // NEW
        media.video.adminEditRemark = adminRemark;
        media.video.adminEditedAt = now;
      }
    });

    event.timeline.departments.poster = {
      acknowledgedAt: null,
      completedAt: null,
    };

    event.timeline.departments.video = {
      acknowledgedAt: null,
      completedAt: null,
    };

    return;
  }

  const path = moduleMap[module];

  if (!event[path]) return;

  if (!event[path].status) {
    event[path].status = {};
  }

  event[path].status.status = "Pending for Acknowledge";
  event[path].status.remarks = "";
  event[path].status.adminEditRemark = adminRemark;
  event[path].status.adminEditedAt = now;

  event.timeline.departments[module] = {
    acknowledgedAt: null,
    completedAt: null,
  };
}

async function validateAccommodationAvailability(
  eventData,
  excludeEventId = null,
) {
  if (
    !eventData.accommodationDetails ||
    !eventData.accommodationDetails.accommodations
  )
    return;
  for (const acc of eventData.accommodationDetails.accommodations) {
    if (acc.roomSelections && acc.roomSelections.length > 0) {
      if (!acc.checkInDateTime || !acc.checkOutDateTime) {
        const error = new Error(
          "checkInDateTime and checkOutDateTime are required when rooms are selected",
        );
        error.name = "ValidationError";
        throw error;
      }

      const availability = await getAvailableRooms({
        startDateTime: acc.checkInDateTime,
        endDateTime: acc.checkOutDateTime,
        excludeEventId: excludeEventId,
      });

      for (const sel of acc.roomSelections) {
        if (sel.roomId) {
          const roomAvail = availability.find(
            (r) => r.roomId.toString() === sel.roomId.toString(),
          );
          if (!roomAvail) {
            const error = new Error(
              `Room ${sel.roomNumber || sel.roomId} not found or inactive.`,
            );
            error.name = "ValidationError";
            throw error;
          }
          if (!roomAvail.available) {
            if (roomAvail.requiresAdminConfirmation) {
              if (sel.adminContacted !== true) {
                const error = new Error(
                  `Room ${roomAvail.venue} ${roomAvail.roomNumber} requires admin confirmation. Please contact the admin before selecting this room.`,
                );

                error.name = "ValidationError";
                throw error;
              }

              // Admin contacted â†’ allow
            } else {
              const error = new Error(
                `Room ${roomAvail.venue} ${roomAvail.roomNumber} is no longer available for the selected date and time. Please select another room.`,
              );

              error.name = "ValidationError";
              throw error;
            }
          }
          if (sel.occupantCount > roomAvail.capacity) {
            const error = new Error(
              `Room ${roomAvail.venue} ${roomAvail.roomNumber} can accommodate a maximum of ${roomAvail.capacity} people.`,
            );
            error.name = "ValidationError";
            throw error;
          }
        }
      }
    }
  }
}

exports.createEvent = async (req, res) => {
  try {
    const payload = {};

    Object.keys(req.body).forEach((key) => {
      payload[key] = deepParse(req.body[key]);
    });

    const eventData = fixArrays({
      ...payload,
      requestDetails: ensureObject(payload.requestDetails),
      mediaRequirementDetails: ensureMediaRequirement(
        payload.mediaRequirementDetails,
      ),
    });
    if (!eventData.timeline) {
      eventData.timeline = {
        departments: {},
      };
    }
    const normalizedStatus = normalizeStatus(payload);
    if (normalizedStatus) {
      eventData.status = normalizedStatus;
      if (normalizedStatus === "Submitted") {
        eventData.isSubmitted = true;
      }
    }

    eventData.requestDetails.organizerDetails = ensureObject(
      eventData.requestDetails.organizerDetails,
    );

    const files = req.files || {};
    if (files.principalApprovalDocument && files.principalApprovalDocument[0]) {
      eventData.requestDetails.organizerDetails.principalApprovalDocument =
        normalizeFileReference(files.principalApprovalDocument[0]);
    }

    if (
      files.previousEventDocumentation &&
      files.previousEventDocumentation[0]
    ) {
      eventData.requestDetails.organizerDetails.previousEventDocumentationDetails =
        normalizeFileReference(files.previousEventDocumentation[0]);
    }

    const mediaDetails = eventData.mediaRequirementDetails.mediaRequirements[0];

    if (files.referencePosterFiles && files.referencePosterFiles.length > 0) {
      mediaDetails.poster.referencePosterFiles = files.referencePosterFiles
        .map(normalizeFileReference)
        .filter(Boolean);
    }

    if (
      files.referenceCertificateFiles &&
      files.referenceCertificateFiles.length > 0
    ) {
      mediaDetails.poster.referenceCertificateFiles =
        files.referenceCertificateFiles
          .map(normalizeFileReference)
          .filter(Boolean);
    }

    if (files.referenceFiles && files.referenceFiles.length > 0) {
      mediaDetails.video.referenceFiles = files.referenceFiles
        .map(normalizeFileReference)
        .filter(Boolean);
    }

    eventData.mediaRequirementDetails.mediaRequirements[0] = mediaDetails;

    const session = await mongoose.startSession();

    try {
      session.startTransaction();

      // =====================================
      // TRANSPORT INVENTORY DEDUCTION
      // =====================================

      if (eventData.status === "Submitted") {
        eventData.timeline.submittedAt = new Date();

        // Generate IQAC Number
        await assignIQACNumber(eventData, session);

        // Deduct Transport Inventory
        // await handleTransportSubmission(eventData, session);
      }

      await validateVenueAvailability(eventData, null);
      await validateAccommodationAvailability(eventData, null);

      const createdEvents = await Event.create([eventData], { session });

      const event = createdEvents[0];

      await session.commitTransaction();

      // ðŸ“§ Send notification
      if (normalizedStatus === "Submitted") {
        await notifyEventCreation(event);
      }

      return res.status(201).json({
        message: "Event created successfully",
        data: event,
      });
    } catch (error) {
      await session.abortTransaction();

      throw error;
    } finally {
      await session.endSession();
    }
  } catch (error) {
    console.error("Error creating event:", error);
    if (error.name === "ValidationError") {
      return res.status(400).json({
        message: error.message || "Validation error",
        errors: error.errors,
        unavailableVenues: error.unavailableVenues,
      });
    }
    res.status(500).json({ message: "Server error" });
  }
};

exports.updateEvent = async (req, res) => {
  try {
    const payload = {};

    Object.keys(req.body).forEach((key) => {
      payload[key] = deepParse(req.body[key]);
    });
    const changedModules = {
      venue: !!payload.venueDetails,
      icts: !!payload.ictsDetails,
      audio: !!payload.audioDetails,
      transport: !!payload.transportDetails,
      refreshment: !!payload.refreshmentDetails,
      accommodation: !!payload.accommodationDetails,
      purchase: !!payload.purchaseDetails,
      media: !!payload.mediaRequirementDetails,
      externalTransport: !!payload.externalTransportDetails,
    };
    const event = await Event.findById(req.params.id);

    if (!event) {
      return res.status(404).json({
        message: "Event not found",
      });
    }
    const oldTransports =
      event.transportDetails?.transports?.map((transport) =>
        transport.toObject ? transport.toObject() : transport,
      ) || [];

    if (payload.organizerId) {
      event.organizerId = payload.organizerId;
    }

    if (payload.requestDetails) {
      event.requestDetails = mergeObjects(
        event.requestDetails || {},
        ensureObject(payload.requestDetails),
      );
    }

    if (payload.venueDetails) {
      event.venueDetails = mergeObjects(
        event.venueDetails || {},
        ensureObject(payload.venueDetails),
      );
      initializeDepartmentStatus(event.venueDetails);
    }

    if (payload.ictsDetails) {
      event.ictsDetails = mergeObjects(
        event.ictsDetails || {},
        ensureObject(payload.ictsDetails),
      );
      initializeDepartmentStatus(event.ictsDetails);
    }

    if (payload.audioDetails) {
      event.audioDetails = mergeObjects(
        event.audioDetails || {},
        ensureObject(payload.audioDetails),
      );
      initializeDepartmentStatus(event.audioDetails);
    }
    const transportChanged = !!payload.transportDetails;
    if (payload.transportDetails) {
      event.transportDetails = mergeObjects(
        event.transportDetails || {},
        ensureObject(payload.transportDetails),
      );
      initializeDepartmentStatus(event.transportDetails);
    }

    if (payload.refreshmentDetails) {
      event.refreshmentDetails = mergeObjects(
        event.refreshmentDetails || {},
        ensureObject(payload.refreshmentDetails),
      );

      initializeDepartmentStatus(event.refreshmentDetails);
    }

    if (payload.accommodationDetails) {
      event.accommodationDetails = mergeObjects(
        event.accommodationDetails || {},
        ensureObject(payload.accommodationDetails),
      );

      initializeDepartmentStatus(event.accommodationDetails);
    }

    if (payload.purchaseDetails) {
      event.purchaseDetails = mergeObjects(
        event.purchaseDetails || {},
        ensureObject(payload.purchaseDetails),
      );
      initializeDepartmentStatus(event.purchaseDetails);
    }

    if (payload.mediaRequirementDetails) {
      event.mediaRequirementDetails = mergeObjects(
        ensureMediaRequirement(event.mediaRequirementDetails),
        ensureMediaRequirement(payload.mediaRequirementDetails),
      );
    }

    if (payload.externalTransportDetails) {
      event.externalTransportDetails = mergeObjects(
        event.externalTransportDetails || {},
        ensureObject(payload.externalTransportDetails),
      );
      initializeDepartmentStatus(event.externalTransportDetails);
    }

    const wasSubmitted = event.isSubmitted;

    const normalizedStatus = normalizeStatus(payload);

    if (normalizedStatus) {
      event.status = normalizedStatus;
      event.isSubmitted = normalizedStatus === "Submitted";
    } else if (payload.hasOwnProperty("isSubmitted")) {
      event.isSubmitted = payload.isSubmitted;
    }

    applyUploadedFiles(event, req.files || {});

    // =====================================
    // TRANSPORT INVENTORY DEDUCTION
    // =====================================

    const becomingSubmitted =
      !wasSubmitted &&
      (normalizedStatus === "Submitted" || payload.isSubmitted === true);

    if (!event.timeline) {
      event.timeline = {
        departments: {},
      };
    }
    // =====================================
    // FIRST TIME SUBMISSION
    // =====================================
    if (becomingSubmitted) {
      event.timeline.submittedAt = new Date();

      // Generate IQAC Number
      await assignIQACNumber(event);

      // await handleTransportSubmission(event);
    }

    // =====================================
    // TRANSPORT UPDATED AFTER SUBMISSION
    // =====================================
    // else if (
    //   wasSubmitted &&
    //   event.isSubmitted &&
    //   transportChanged &&
    //   !event.transportInventoryRestored
    // ) {
    //   // RESTORE OLD VEHICLES
    //
    //   for (const transport of oldTransports) {
    //     await restoreTransportInventory(transport.vehicles);
    //   }
    //
    //   // DEDUCT NEW VEHICLES
    //
    //   await handleTransportSubmission(event);
    // }
    if (event.adminApproval) {
      Object.entries(changedModules).forEach(([module, changed]) => {
        if (changed) {
          resetDepartment(event, module, payload.adminEditRemark || "");
        }
      });
    }
    event.timeline.updatedAt = new Date();

    await validateVenueAvailability(event, event._id);
    await validateAccommodationAvailability(event, event._id);

    const updatedEvent = await event.save();
    if (becomingSubmitted) {
      await notifyEventCreation(updatedEvent);
    }

    res
      .status(200)
      .json({ message: "Event updated successfully", data: updatedEvent });
  } catch (error) {
    console.error("Error updating event:", error);
    if (error.name === "ValidationError") {
      return res.status(400).json({
        message: error.message || "Validation error",
        errors: error.errors,
        unavailableVenues: error.unavailableVenues,
      });
    }
    res.status(500).json({
      message: "Server error",
      error: error.message,
    });
  }
};

exports.submitEvent = async (req, res) => {
  try {
    const payload = {};
    Object.keys(req.body).forEach((key) => {
      payload[key] = deepParse(req.body[key]);
    });

    const event = await Event.findById(req.params.id);
    if (!event) {
      return res.status(404).json({ message: "Event not found" });
    }

    if (payload.requestDetails) {
      event.requestDetails = mergeObjects(
        event.requestDetails || {},
        ensureObject(payload.requestDetails),
      );
    }
    if (payload.venueDetails) {
      event.venueDetails = mergeObjects(
        event.venueDetails || {},
        ensureObject(payload.venueDetails),
      );
      initializeDepartmentStatus(event.venueDetails);
    }

    if (payload.ictsDetails) {
      event.ictsDetails = mergeObjects(
        event.ictsDetails || {},
        ensureObject(payload.ictsDetails),
      );
      initializeDepartmentStatus(event.ictsDetails);
    }

    if (payload.audioDetails) {
      event.audioDetails = mergeObjects(
        event.audioDetails || {},
        ensureObject(payload.audioDetails),
      );
      initializeDepartmentStatus(event.audioDetails);
    }

    if (payload.transportDetails) {
      event.transportDetails = mergeObjects(
        event.transportDetails || {},
        ensureObject(payload.transportDetails),
      );
      initializeDepartmentStatus(event.transportDetails);
    }

    if (payload.refreshmentDetails) {
      event.refreshmentDetails = mergeObjects(
        event.refreshmentDetails || {},
        ensureObject(payload.refreshmentDetails),
      );
      initializeDepartmentStatus(event.refreshmentDetails);
    }

    if (payload.accommodationDetails) {
      event.accommodationDetails = mergeObjects(
        event.accommodationDetails || {},
        ensureObject(payload.accommodationDetails),
      );
      initializeDepartmentStatus(event.accommodationDetails);
    }

    if (payload.purchaseDetails) {
      event.purchaseDetails = mergeObjects(
        event.purchaseDetails || {},
        ensureObject(payload.purchaseDetails),
      );
      initializeDepartmentStatus(event.purchaseDetails);
    }

    if (payload.mediaRequirementDetails) {
      event.mediaRequirementDetails = mergeObjects(
        ensureMediaRequirement(event.mediaRequirementDetails),
        ensureMediaRequirement(payload.mediaRequirementDetails),
      );
    }

    if (payload.externalTransportDetails) {
      event.externalTransportDetails = mergeObjects(
        event.externalTransportDetails || {},
        ensureObject(payload.externalTransportDetails),
      );
      initializeDepartmentStatus(event.externalTransportDetails);
    }

    const wasSubmitted = event.isSubmitted;

    const normalizedStatus = normalizeStatus({
      ...payload,
      isSubmitted: true,
    });

    event.status = normalizedStatus || "Submitted";
    event.isSubmitted = true;

    if (!wasSubmitted) {
      await assignIQACNumber(event);
    }

    if (!event.timeline) {
      event.timeline = {
        departments: {},
      };
    }
    event.timeline.submittedAt = new Date();

    applyUploadedFiles(event, req.files || {});

    // =====================================
    // TRANSPORT INVENTORY DEDUCTION
    // =====================================

    // if (!wasSubmitted) {
    //   await handleTransportSubmission(event);
    // }

    await validateVenueAvailability(event, event._id);
    await validateAccommodationAvailability(event, event._id);
    validateInternalStudentsBreakdown(event);

    const updatedEvent = await event.save();
    if (!wasSubmitted) {
      await notifyEventCreation(updatedEvent);
    }

    res
      .status(200)
      .json({ message: "Event submitted successfully", data: updatedEvent });
  } catch (error) {
    console.error("Error submitting event:", error);
    if (error.name === "ValidationError") {
      return res.status(400).json({
        message: error.message || "Validation error",
        errors: error.errors,
        unavailableVenues: error.unavailableVenues,
      });
    }
    res.status(500).json({ message: "Server error" });
  }
};

exports.getAllEvents = async (req, res) => {
  try {
    const events = await Event.find();
    res
      .status(200)
      .json({ message: "Events fetched successfully", data: events });
  } catch (error) {
    console.error("Error fetching events:", error);
    res.status(500).json({ message: "Server error" });
  }
};

exports.getEventById = async (req, res) => {
  try {
    const { id } = req.params;
    const { module } = req.query;

    let projection = {};

    // âœ… Module based projection
    if (module) {
      projection = {
        requestDetails: 1,
        status: 1,
        iqacNumber: 1,
      };

      switch (module) {
        case "venue":
          projection["venueDetails"] = 1;
          break;

        case "icts":
          projection["ictsDetails"] = 1;
          break;

        case "audio":
          projection["audioDetails"] = 1;
          break;

        case "transport":
          projection["transportDetails"] = 1;
          break;

        case "refreshment":
          projection["refreshmentDetails"] = 1;
          break;

        case "accommodation":
          projection["accommodationDetails"] = 1;
          break;

        case "purchase":
          projection["purchaseDetails"] = 1;
          break;

        case "media":
          projection["mediaRequirementDetails"] = 1;
          break;

        case "externalTransports":
          projection["externalTransportDetails"] = 1;
          break;
      }
    }

    const event = module
      ? await Event.findById(id).select(projection)
      : await Event.findById(id);

    if (!event) {
      return res.status(404).json({
        message: "Event not found",
      });
    }

    res.status(200).json({
      message: "Event fetched successfully",
      data: event,
    });
  } catch (error) {
    console.error("Error fetching event:", error);

    res.status(500).json({
      message: "Server error",
    });
  }
};

exports.deleteEvent = async (req, res) => {
  try {
    const id = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ message: "Invalid ID" });
    }

    const event = await Event.findById(id);

    if (!event) {
      return res.status(404).json({ message: "Event not found" });
    }

    if (event.isSubmitted && event.iqacNumber) {
      const deleteRemarks = String(
        req.body?.remarks || req.body?.deletionRemarks || "",
      ).trim();

      if (!deleteRemarks) {
        return res.status(400).json({
          message: "Delete remarks are required for soft deletion",
        });
      }

      event.status = "Deleted";
      event.isDeleted = true;
      event.deleteRemarks = deleteRemarks;
      await event.save();

      return res.status(200).json({
        success: true,
        message: "Event soft deleted successfully",
        data: event,
      });
    }

    const deleted = await Event.findByIdAndDelete(id);

    return res.status(200).json({
      success: true,
      message: "Event deleted successfully",
      data: deleted,
    });
  } catch (err) {
    console.error("âŒ DELETE ERROR:", err);
    return res.status(500).json({
      success: false,
      message: "Server error",
    });
  }
};

exports.getFilteredEvents = async (req, res) => {
  try {
    const { department, eventType, module, status } = req.query;

    // ðŸ”¹ FILTER
    let filter = {};

    if (department) {
      filter["requestDetails.organizerDetails.organizingDepartment"] =
        department;
    }

    if (eventType) {
      filter["requestDetails.eventDetails.eventType"] = eventType;
    }

    if (status) {
      filter["status"] = status;
    }

    let events;

    // âœ… If module is provided â†’ use projection
    if (module) {
      let projection = {
        requestDetails: 1,
        status: 1,
      };

      switch (module) {
        case "venue":
          projection["venueDetails"] = 1;
          break;
        case "icts":
          projection["ictsDetails"] = 1;
          break;
        case "audio":
          projection["audioDetails"] = 1;
          break;
        case "transport":
          projection["transportDetails"] = 1;
          break;
        case "refreshment":
          projection["refreshmentDetails"] = 1;
          break;
        case "accommodation":
          projection["accommodationDetails"] = 1;
          break;
        case "purchase":
          projection["purchaseDetails"] = 1;
          break;
        case "media":
          projection["mediaRequirementDetails"] = 1;
          break;
      }

      events = await Event.find(filter).select(projection);
    } else {
      // âœ… No module â†’ return full document
      events = await Event.find(filter);
    }

    res.status(200).json({
      message: "Events fetched successfully",
      count: events.length,
      data: events,
    });
  } catch (error) {
    console.error("Error fetching events:", error);
    res.status(500).json({ message: "Server error" });
  }
};

exports.updateEventStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { action, module, mediaType, remarks, reason } = req.body;

    const event = await Event.findById(id);

    if (!event) {
      return res.status(404).json({ message: "Event not found" });
    }

    const moduleMap = {
      venue: "venueDetails",
      icts: "ictsDetails",
      audio: "audioDetails",
      transport: "transportDetails",
      externalTransport: "externalTransportDetails",
      refreshment: "refreshmentDetails",
      accommodation: "accommodationDetails",
      purchase: "purchaseDetails",
      media: "mediaRequirementDetails",
    };

    let shouldNotifySubmission = false;

    switch (action) {
      case "submit":
        await validateVenueAvailability(event, event._id);
        await validateAccommodationAvailability(event, event._id);
        validateInternalStudentsBreakdown(event);
        if (!event.iqacNumber) {
          await assignIQACNumber(event);
        }
        event.isSubmitted = true;
        event.status = "Submitted";
        if (!event.timeline) {
          event.timeline = {
            departments: {},
          };
        }
        event.timeline.submittedAt = new Date();
        shouldNotifySubmission = true;
        break;

      case "hodApprove":
        event.isHodApproved = true;
        event.status = "HodApproved";
        if (!event.timeline) {
          event.timeline = {
            departments: {},
          };
        }
        event.timeline.hodApprovedAt = new Date();
        // ðŸ“§ Send notification for HOD approval
        await notifyHODApproval(event);
        break;

      case "adminApprove":
        event.adminApproval = true;
        event.status = "Approved";
        if (!event.timeline) {
          event.timeline = {
            departments: {},
          };
        }
        event.timeline.adminApprovedAt = new Date();
        await allocateDefaultMediaStaff(event);
        // ðŸ“§ Send notification for admin approval and to department heads
        await notifyAdminApproval(event);
        await notifyDepartmentHeads(event);
        break;

      case "reject":
        event.status = "Rejected";
        // if (
        //   event.isSubmitted &&
        //   !event.transportInventoryRestored &&
        //   event.transportDetails?.transports?.length
        // ) {
        //   for (const transport of event.transportDetails.transports) {
        //     await restoreTransportInventory(transport.vehicles);
        //   }
        //
        //   event.transportInventoryRestored = true;
        // }
        if (!event.timeline) {
          event.timeline = {
            departments: {},
          };
        }
        event.timeline.rejectedAt = new Date();
        event.rejectReason = reason || "";
        // ðŸ“§ Send notification for rejection
        await notifyEventRejection(event, reason || "");
        break;

      case "close":
        // Validate all required conditions before closing
        const missingConditions = [];

        if (!event.adminApproval) {
          missingConditions.push("Admin approval is required");
        }
        if (!event.isDocumentsCompleted) {
          missingConditions.push("Event documents must be completed");
        }
        if (!event.isExpenditureCompleted) {
          missingConditions.push("Event expenditure must be completed");
        }
        if (!event.isFeedbackCompleted) {
          missingConditions.push("Event feedback must be completed");
        }

        if (missingConditions.length > 0) {
          return res.status(400).json({
            success: false,
            message:
              "Cannot close event. The following conditions must be met:",
            conditions: missingConditions,
          });
        }

        event.status = "Closed";
        if (!event.timeline) {
          event.timeline = {
            departments: {},
          };
        }
        event.timeline.closedAt = new Date();
        event.isClosed = true;
        // if (
        //   event.isSubmitted &&
        //   !event.transportInventoryRestored &&
        //   event.transportDetails?.transports?.length
        // ) {
        //   for (const transport of event.transportDetails.transports) {
        //     await restoreTransportInventory(transport.vehicles);
        //   }
        //
        //   event.transportInventoryRestored = true;
        // }
        // ðŸ“§ Send notification for event closure
        await notifyEventClosure(event, reason || "");
        break;

      case "acknowledge": {
        if (!module) {
          return res.status(400).json({
            message: "Module is required for acknowledgement",
          });
        }

        const path = moduleMap[module];

        if (!path) {
          return res.status(400).json({ message: "Invalid module" });
        }

        if (!event[path]) {
          event[path] = {};
        }
        if (!event.timeline) {
          event.timeline = {};
        }

        if (!event.timeline.departments) {
          event.timeline.departments = {};
        }

        if (module === "media") {
          if (!mediaType || !["poster", "video"].includes(mediaType)) {
            return res.status(400).json({
              message: "Valid mediaType is required for media module",
            });
          }

          event[path].mediaRequirements.forEach((media) => {
            if (!event.timeline.departments[mediaType]) {
              event.timeline.departments[mediaType] = {};
            }

            event.timeline.departments[mediaType].acknowledgedAt = new Date();
            media[mediaType].status = "Acknowledged";
            media[mediaType].remarks = remarks || "";
          });
        } else {
          if (!event[path].status) {
            event[path].status = {};
          }

          event[path].status.status = "Acknowledged";
          if (!event.timeline.departments[module]) {
            event.timeline.departments[module] = {};
          }

          event.timeline.departments[module].acknowledgedAt = new Date();
          event[path].status.remarks = remarks || "";
        }

        break;
      }
      case "adminCancel": {
        if (!module) {
          return res.status(400).json({
            message: "Module is required for admin cancellation",
          });
        }

        const path = moduleMap[module];

        if (!path) {
          return res.status(400).json({ message: "Invalid module" });
        }

        if (!event[path]) {
          event[path] = {};
        }

        if (module === "media") {
          if (!mediaType || !["poster", "video"].includes(mediaType)) {
            return res.status(400).json({
              message: "Valid mediaType is required for media module",
            });
          }

          event[path].mediaRequirements.forEach((media) => {
            media[mediaType].status = "Admin Cancelled";
          });
        } else {
          if (!event[path].status) {
            event[path].status = {};
          }

          event[path].status.status = "Admin Cancelled";
        }

        break;
      }
      case "complete": {
        if (!module) {
          return res.status(400).json({
            message: "Module is required for completion",
          });
        }

        const path = moduleMap[module];

        if (!path) {
          return res.status(400).json({ message: "Invalid module" });
        }

        if (!event[path]) {
          event[path] = {};
        }
        if (!event.timeline) {
          event.timeline = {};
        }

        if (!event.timeline.departments) {
          event.timeline.departments = {};
        }

        if (module === "media") {
          if (!mediaType || !["poster", "video"].includes(mediaType)) {
            return res.status(400).json({
              message: "Valid mediaType is required for media module",
            });
          }

          event[path].mediaRequirements.forEach((media) => {
            media[mediaType].status = "Completed";
            media[mediaType].remarks = remarks || "";
            if (!event.timeline.departments[mediaType]) {
              event.timeline.departments[mediaType] = {};
            }

            event.timeline.departments[mediaType].completedAt = new Date();
          });
        } else {
          if (!event[path].status) {
            event[path].status = {};
          }

          event[path].status.status = "Completed";
          if (!event.timeline.departments[module]) {
            event.timeline.departments[module] = {};
          }

          event.timeline.departments[module].completedAt = new Date();
          event[path].status.remarks = remarks || "";
        }

        break;
      }

      default:
        return res.status(400).json({ message: "Invalid action" });
    }

    await event.save();
    if (shouldNotifySubmission) {
      await notifyEventCreation(event);
    }

    res.status(200).json({
      message: "Status updated successfully",
      data: event,
    });
  } catch (error) {
    console.error("Status update error:", error);
    if (error.name === "ValidationError") {
      return res.status(400).json({
        message: error.message || "Validation error",
        errors: error.errors,
        unavailableVenues: error.unavailableVenues,
      });
    }
    res.status(500).json({ message: "Server error" });
  }
};

exports.getRequirementDetails = async (req, res) => {
  try {
    const { id } = req.params;

    const event = await Event.findById(id).select(`
      requestDetails.requirementDetails
      requestDetails.organizerDetails.financeRequired
      venueDetails.status
      ictsDetails.status
      audioDetails.status
      transportDetails.status
      externalTransportDetails.status
      refreshmentDetails.status
      accommodationDetails.status
      purchaseDetails.status
      mediaRequirementDetails.mediaRequirements.poster
      mediaRequirementDetails.mediaRequirements.video
    `);

    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    const requirementDetails = event.requestDetails?.requirementDetails || {};

    const financeRequired =
      event.requestDetails?.organizerDetails?.financeRequired || false;

    const media = event.mediaRequirementDetails?.mediaRequirements?.[0];

    const departments = {
      venue: {
        required: requirementDetails.venueRequired,
        status: event.venueDetails?.status || null,
      },

      icts: {
        required: requirementDetails.ictsRequired,
        status: event.ictsDetails?.status || null,
      },

      audio: {
        required: requirementDetails.audioRequired,
        status: event.audioDetails?.status || null,
      },

      transport: {
        required: requirementDetails.transportRequired,
        status: event.transportDetails?.status || null,
      },

      externalTransport: {
        required: requirementDetails.externalTransportRequired,
        status: event.externalTransportDetails?.status || null,
      },

      refreshment: {
        required: Boolean(
          requirementDetails.refreshmentRequired ||
            requirementDetails.foodRequired,
        ),
        status: event.refreshmentDetails?.status || null,
      },

      accommodation: {
        required: requirementDetails.accommodationRequired,
        status: event.accommodationDetails?.status || null,
      },

      purchase: {
        required: financeRequired,
        status: event.purchaseDetails?.status || null,
      },

      poster: {
        required: requirementDetails.mediaRequired,
        status: media?.poster
          ? {
              status: media.poster.status,
              remarks: media.poster.remarks,
              adminEditRemark: media.poster.adminEditRemark,
              adminEditedAt: media.poster.adminEditedAt,
            }
          : null,
      },

      video: {
        required: requirementDetails.mediaRequired,
        status: media?.video
          ? {
              status: media.video.status,
              remarks: media.video.remarks,
              adminEditRemark: media.video.adminEditRemark,
              adminEditedAt: media.video.adminEditedAt,
            }
          : null,
      },
    };

    return res.status(200).json({
      success: true,
      departments,
    });
  } catch (error) {
    console.error("Error fetching requirement details:", error);

    return res.status(500).json({
      success: false,
      message: "Server Error",
    });
  }
};

// Get draft event for a particular user
exports.getUserDraftEvents = async (req, res) => {
  try {
    const { organizerId } = req.params;

    const draftEvents = await Event.find({
      organizerId,
      status: "Draft",
      isSubmitted: false,
    }).sort({ updatedAt: -1 });

    // no drafts found
    if (!draftEvents || draftEvents.length === 0) {
      return res.status(200).json({
        success: true,
        hasDrafts: false,
        totalDrafts: 0,
        message: "No draft events found",
        data: [],
      });
    }

    // drafts found
    return res.status(200).json({
      success: true,
      hasDrafts: true,
      totalDrafts: draftEvents.length,
      message: "Draft events fetched successfully",
      data: draftEvents,
    });
  } catch (error) {
    console.error("Get Draft Events Error:", error);

    return res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

exports.requestMediaStaffChange = async (req, res) => {
  try {
    const { id } = req.params;

    const { mediaType, requestedStaff, reason } = req.body;

    const event = await Event.findById(id);

    if (!event) {
      return res.status(404).json({
        message: "Event not found",
      });
    }

    if (!mediaType || !["poster", "video"].includes(mediaType)) {
      return res.status(400).json({
        message: "Valid mediaType is required",
      });
    }

    event.mediaRequirementDetails.mediaRequirements.forEach((media) => {
      media[mediaType].staffChangeRequest = {
        requested: true,

        requestedStaff,

        staffChangeStatus: "Pending",

        staffChangeReason: reason,

        rejectReason: "",

        approvedAt: null,
      };
    });

    await event.save();

    res.status(200).json({
      message: `${mediaType} staff change requested successfully`,
      data: event,
    });
  } catch (error) {
    console.error("Staff change request error:", error);

    res.status(500).json({
      message: "Server error",
    });
  }
};

exports.checkVenueAvailability = async (req, res) => {
  try {
    const {
      eventSchedule = [],
      venues = [],
      excludeEventId,
      eventId,
    } = req.body;

    if (!Array.isArray(eventSchedule) || !eventSchedule.length) {
      return res.status(400).json({
        success: false,
        message: "Event schedule is required.",
      });
    }

    if (!Array.isArray(venues) || !venues.length) {
      return res.status(400).json({
        success: false,
        message: "Venue list is required.",
      });
    }

    const result = await getVenueAvailability({
      eventSchedule,
      venues,
      excludeEventId: excludeEventId || eventId || null,
    });

    return res.status(200).json({
      success: true,
      status: result.status,
      message: result.message,
      data: {
        available: result.available,
        unavailable: result.unavailable,
      },
    });
  } catch (error) {
    console.error("Venue Availability Check Error:", error);

    return res.status(500).json({
      success: false,
      message: "Server Error",
    });
  }
};

// Get basic event details for a specific event
exports.getBasicEvents = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const event = await Event.findById(id)
      .select(
        "iqacNumber requestDetails.eventDetails.eventName requestDetails.eventDetails.eventSchedule requestDetails.organizerDetails.organizingDepartment requestDetails.organizerDetails.advanceAmount requestDetails.organizerDetails.purposeOfAdvance requestDetails.organizerDetails.organizers organizerId createdAt timeline.submittedAt",
      )
      .populate(
        "organizerId",
        "salutation firstName lastName empId designation department email phone",
      )
      .lean();

    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    const eventSchedule =
      event.requestDetails?.eventDetails?.eventSchedule || [];
    const firstEventDate = eventSchedule[0]?.eventDate;

    // Guests are recorded against each event day in the event schedule.
    const allGuests = eventSchedule.flatMap((day) =>
      Array.isArray(day.guests)
        ? day.guests.map((guest) => guest.name).filter(Boolean)
        : [],
    );

    const organizerDetails = event.requestDetails?.organizerDetails || {};

    const basicEventData = {
      eventId: event._id,
      iqacNumber: event.iqacNumber || "Not Assigned",
      eventName: event.requestDetails?.eventDetails?.eventName || "N/A",
      eventDate: firstEventDate || null,
      guestNames: allGuests.length > 0 ? allGuests : [],
      organizingDepartment: organizerDetails.organizingDepartment || "N/A",
      advanceAmount: organizerDetails.advanceAmount || 0,
      purposeOfAdvance: organizerDetails.purposeOfAdvance || "N/A",
      dateAdvanceTaken: event.createdAt || null,
      submissionDate: event.timeline?.submittedAt || null,
      organizerDetails: event.organizerId
        ? {
            facultyId: event.organizerId._id,
            salutation: event.organizerId.salutation || "N/A",
            firstName: event.organizerId.firstName || "N/A",
            lastName: event.organizerId.lastName || "N/A",
            empId: event.organizerId.empId || "N/A",
            designation: event.organizerId.designation || "N/A",
            department: event.organizerId.department || "N/A",
            email: event.organizerId.email || "N/A",
            mobile: event.organizerId.phone || "N/A",
          }
        : null,
    };

    res.status(200).json({
      success: true,
      data: basicEventData,
    });
  } catch (error) {
    console.error("Get Basic Events Error:", error);
    return res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

// Get required documents for an event based on event type
exports.getEventRequiredDocuments = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const event = await Event.findById(id)
      .select(
        "requestDetails.eventDetails.eventType requestDetails.eventDetails.eventName status",
      )
      .lean();

    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    const eventType = event.requestDetails?.eventDetails?.eventType;

    if (!eventType) {
      return res.status(404).json({
        success: false,
        message: "Event type not found",
      });
    }

    const eventRequirements = await EventRequirement.findOne({
      eventType: eventType,
    }).lean();

    if (!eventRequirements) {
      return res.status(404).json({
        success: false,
        message: "No document requirements found for this event type",
      });
    }

    const activeDocuments = eventRequirements.documents
      .filter((doc) => doc.isActive)
      .sort((a, b) => a.order - b.order);

    res.status(200).json({
      success: true,
      data: {
        eventId: event._id,
        eventName: event.requestDetails?.eventDetails?.eventName,
        eventType: eventType,
        requiredDocuments: activeDocuments.map((doc) => ({
          name: doc.name,
          order: doc.order,
        })),
        totalRequired: activeDocuments.length,
      },
    });
  } catch (error) {
    console.error("Get Event Required Documents Error:", error);
    return res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

exports.updateDocumentExpenditureApproval = async (req, res) => {
  try {
    const { id } = req.params;
    const { approved } = req.body;

    if (
      req.user.role !== "admin" &&
      req.user.isadmin !== true &&
      req.user.role !== "superadmin"
    ) {
      return res.status(403).json({
        success: false,
        message: "Only admin can perform this action",
      });
    }

    const event = await Event.findById(id);

    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    if (
      !event.isDocumentsCompleted ||
      !event.isExpenditureCompleted ||
      !event.isFeedbackCompleted
    ) {
      return res.status(400).json({
        success: false,
        message:
          "isDocumentsCompleted, isExpenditureCompleted, and isFeedbackCompleted must all be true before changing this status",
      });
    }

    event.documentExpenditureApproved = !!approved;
    
    if (approved) {
      event.isClosed = true;
      event.status = "Closed";
      if (!event.timeline) event.timeline = {};
      event.timeline.closedAt = new Date();
    }

    await event.save();

    if (approved) {
      // ðŸ“§ Send notification for event closure
      await notifyEventClosure(event, "Final documents and expenditure approved");
    }

    return res.status(200).json({
      success: true,
      message: "documentExpenditureApproved updated successfully",
      data: event,
    });
  } catch (error) {
    console.error("Get Basic Events Error:", error);
    return res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

// Get required documents for an event based on event type
exports.getEventRequiredDocuments = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const event = await Event.findById(id)
      .select(
        "requestDetails.eventDetails.eventType requestDetails.eventDetails.eventName status",
      )
      .lean();

    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    const eventType = event.requestDetails?.eventDetails?.eventType;

    if (!eventType) {
      return res.status(404).json({
        success: false,
        message: "Event type not found",
      });
    }

    const eventRequirements = await EventRequirement.findOne({
      eventType: eventType,
    }).lean();

    if (!eventRequirements) {
      return res.status(404).json({
        success: false,
        message: "No document requirements found for this event type",
      });
    }

    const activeDocuments = eventRequirements.documents
      .filter((doc) => doc.isActive)
      .sort((a, b) => a.order - b.order);

    res.status(200).json({
      success: true,
      data: {
        eventId: event._id,
        eventName: event.requestDetails?.eventDetails?.eventName,
        eventType: eventType,
        requiredDocuments: activeDocuments.map((doc) => ({
          name: doc.name,
          order: doc.order,
        })),
        totalRequired: activeDocuments.length,
      },
    });
  } catch (error) {
    console.error("Get Event Required Documents Error:", error);
    return res.status(500).json({
      success: false,
      message: "Server Error",
      error: error.message,
    });
  }
};

exports.checkFacultyEventRestriction = async (req, res) => {
  try {
    const { facultyId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(facultyId)) {
      return res.status(400).json({ success: false, message: "Invalid facultyId" });
    }
    const facultyObjectId = new mongoose.Types.ObjectId(facultyId);
    const activeEvents = await Event.find({
      status: { $nin: ["Draft", "Closed", "Rejected", "Deleted"] },
      isClosed: { $ne: true },
      $or: [
        { organizerId: facultyObjectId },
        { "requestDetails.organizerDetails.organizers.facultyId": facultyObjectId },
      ],
    })
      .select("requestDetails.eventDetails.eventSchedule requestDetails.eventDetails.eventName isClosed status")
      .lean();
    if (!activeEvents || activeEvents.length === 0) {
      return res.status(200).json({ actionRestricted: false });
    }
    const TEN_DAYS_MS = 10 * 24 * 60 * 60 * 1000;
    const now = new Date();
    for (const event of activeEvents) {
      const schedule = event.requestDetails?.eventDetails?.eventSchedule || [];
      if (schedule.length === 0) continue;
      const lastEventDate = schedule.reduce((latest, day) => {
        if (!day.eventDate) return latest;
        const d = new Date(day.eventDate);
        return d > latest ? d : latest;
      }, new Date(0));
      if (lastEventDate >= now) continue;
      const msSinceEnd = now - lastEventDate;
      if (msSinceEnd > TEN_DAYS_MS) {
        const eventName = event.requestDetails?.eventDetails?.eventName || "a previous event";
        return res.status(200).json({
          actionRestricted: true,
          message: "You haven't closed the previous event. Please close it before registering a new event.",
          eventId: event._id,
          eventName,
        });
      }
    }
    return res.status(200).json({ actionRestricted: false });
  } catch (error) {
    console.error("Check Faculty Event Restriction Error:", error);
    return res.status(500).json({ success: false, message: "Server Error", error: error.message });
  }
};


exports.resetEventClosing = async (req, res) => {
  const { id } = req.params;

  if (!mongoose.Types.ObjectId.isValid(id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid event ID",
    });
  }

  const session = await mongoose.startSession();

  try {
    session.startTransaction();

    const event = await Event.findById(id).session(session);

    if (!event) {
      await session.abortTransaction();

      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    // Delete only records belonging to this event
    const expenditureResult =
      await EventExpenditure.deleteMany(
        { eventId: event._id },
        { session }
      );

    const closingDocumentResult =
      await EventClosingDocument.deleteMany(
        { eventId: event._id },
        { session }
      );

    const feedbackResult = await Feedback.deleteMany(
      { eventId: event._id },
      { session }
    );

    // Reset the event's closing workflow
    event.isDocumentsCompleted = false;
    event.isExpenditureCompleted = false;
    event.isFeedbackCompleted = false;
    event.documentExpenditureApproved = false;
    event.isClosed = false;

    // Reopen the event at the approved stage
    event.status = "Approved";

    // Clear references to deleted feedback documents
    event.feedbacks = [];

    // Clear the closure timestamp
    if (event.timeline) {
      event.timeline.closedAt = null;
    }

    await event.save({ session });

    await session.commitTransaction();

    return res.status(200).json({
      success: true,
      message:
        "Event closing process reset successfully",
      data: {
        eventId: event._id,
        status: event.status,
        isDocumentsCompleted: event.isDocumentsCompleted,
        isExpenditureCompleted: event.isExpenditureCompleted,
        isFeedbackCompleted: event.isFeedbackCompleted,
        documentExpenditureApproved:
          event.documentExpenditureApproved,
        isClosed: event.isClosed,
        deleted: {
          expenditures: expenditureResult.deletedCount,
          closingDocuments:
            closingDocumentResult.deletedCount,
          feedbacks: feedbackResult.deletedCount,
        },
      },
    });
  } catch (error) {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }

    console.error("Reset event closing error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to reset event closing process",
      error: error.message,
    });
  } finally {
    await session.endSession();
  }
};