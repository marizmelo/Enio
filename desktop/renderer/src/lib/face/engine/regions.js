// Which of MediaPipe's 478 face landmarks is which part of the face.
//
// The indices are MediaPipe Face Mesh's (Apache-2.0); each loop below is one
// of the four open edges of the mesh in tessellation.js, or one of the
// contours the package lists. "Right" and "left" are the subject's own, as
// MediaPipe has them: the right eye is on the left of an unmirrored photo.
//
// SYSTMS-Pose reads Sapiens' 308 points; this table is what stands in for
// its goliath308 groups, so everything above it can stay in terms of parts.

export const LANDMARKS = 478;
/** The mesh covers these; 468..477 are the irises, which belong to no triangle. */
export const MESH_LANDMARKS = 468;

// Each eye as a closed loop, outer corner first, over the top and back along the bottom.
export const EYE_R = [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7];
export const EYE_L = [263, 466, 388, 387, 386, 385, 384, 398, 362, 382, 381, 380, 374, 373, 390, 249];

// An upper-lid point and the lower-lid point it meets when the eye shuts.
export const LID_PAIRS_R = [[246, 7], [161, 163], [160, 144], [159, 145], [158, 153], [157, 154], [173, 155]];
export const LID_PAIRS_L = [[466, 249], [388, 390], [387, 373], [386, 374], [385, 380], [384, 381], [398, 382]];

export const EYE_CORNERS_R = [33, 133];
export const EYE_CORNERS_L = [362, 263];

export const IRIS_R = { center: 468, rim: [469, 470, 471, 472] };
export const IRIS_L = { center: 473, rim: [474, 475, 476, 477] };

export const BROW_R = [46, 53, 52, 65, 55, 70, 63, 105, 66, 107];
export const BROW_L = [276, 283, 282, 295, 285, 300, 293, 334, 296, 336];

// The lips as two closed loops, the subject's right corner first.
export const LIPS_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
export const LIPS_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
// A lip is four rows of points from its outer edge to its inner one, and
// all four belong to it: with only the edges named, the two rows between
// stayed where they were while the edge moved through them.
export const UPPER_LIP_INNER = [191, 80, 81, 82, 13, 312, 311, 310, 415];
export const LOWER_LIP_INNER = [324, 318, 402, 317, 14, 87, 178, 88, 95];
export const UPPER_LIP = [
  185, 40, 39, 37, 0, 267, 269, 270, 409,
  184, 74, 73, 72, 11, 302, 303, 304, 408,
  183, 42, 41, 38, 12, 268, 271, 272, 407,
  ...UPPER_LIP_INNER,
];
export const LOWER_LIP = [
  375, 321, 405, 314, 17, 84, 181, 91, 146,
  320, 404, 315, 16, 85, 180, 90, 77,
  325, 319, 403, 316, 15, 86, 179, 89, 96,
  ...LOWER_LIP_INNER,
];
export const MOUTH_CORNERS = { right: [61, 78], left: [291, 308] };
export const LIP_TOP = 13;
export const LIP_BOTTOM = 14;

export const NOSE_BRIDGE = [168, 6, 197, 195, 5, 4];
export const NOSE_BASE = [129, 64, 98, 97, 2, 326, 327, 294, 358];
export const NOSE_TIP = 1;
export const CHIN = 152;

// The outline of the face, as the mesh's outer edge runs.
export const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377,
  152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];
// Where the head is about as deep as the ears: depth is measured from here.
export const TEMPLES = [234, 454];

// What the dot drawing colours each part. The lips are SYSTMS-Pose's own
// colours; the rest are chosen to read apart at a glance.
export const DOT_GROUPS = [
  { name: "oval_right", points: FACE_OVAL.slice(19), colour: [0, 200, 200] },
  { name: "oval_left", points: FACE_OVAL.slice(1, 18), colour: [230, 220, 0] },
  { name: "brows", points: [...BROW_R, ...BROW_L], colour: [255, 255, 255] },
  { name: "nose_bridge", points: NOSE_BRIDGE, colour: [255, 255, 255] },
  { name: "nose_base", points: NOSE_BASE, colour: [0, 200, 0] },
  { name: "eye_right", points: EYE_R, colour: [150, 90, 255] },
  { name: "eye_left", points: EYE_L, colour: [255, 150, 40] },
  { name: "iris", points: [IRIS_R.center, ...IRIS_R.rim, IRIS_L.center, ...IRIS_L.rim], colour: [60, 130, 255] },
  { name: "lips_outer", points: LIPS_OUTER, colour: [192, 0, 0] },
  { name: "lips_inner", points: LIPS_INNER, colour: [0, 192, 192] },
  { name: "chin", points: [CHIN, 10], colour: [255, 255, 255] },
];
