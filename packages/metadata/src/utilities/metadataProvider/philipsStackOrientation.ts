import { mat4, vec3 } from 'gl-matrix';

/**
 * Philips MR private stack geometry.
 *
 * A Philips multi-stack image (for example a lumbar disc series) keeps one
 * item per stack in the private Stack Sequence (2001,105F). Each item gives
 * (2001,102D) Number of Stack Slices, (2001,1035) Stack Slice Number (the
 * number of the stack's first slice in the slice numbering of the whole
 * acquisition) and the stack angulation in degrees about the scanner axes:
 * (2005,1071) AP, (2005,1072) FH and (2005,1073) RL. The functional groups of
 * such an image can hold one shared orientation for every frame, which is only
 * right for the first stack.
 */

/**
 * More details on some of the private tags are derived from PAR/REC file format.
 *
 * DICOM        Name                      PAR field                         Match
 * -----------  ------------------------  --------------------------------  -----------------
 * (2005,1071)  Stack Angulation AP       image angulation, 1st value (ap)  direct
 * (2005,1072)  Stack Angulation FH       image angulation, 2nd value (fh)  direct
 * (2005,1073)  Stack Angulation RL       image angulation, 3rd value (rl)  direct
 * (0020,0032)  Image Position (Patient)  image offcentre (ap,fh,rl)        see spcia note below
 * (2001,102D)  Number of Stack Slices    Max. number of slices/locations   single stack only
 * (2001,1035)  Stack Slice Number        none; closest is slice number     inferred; not a frame number
 *
 * Angles: in degrees. The header's "Angulation midslice(ap,fh,rl)" is one set
 * for the whole file, so use the per-image values for multi-stack data.
 *
 * Position: PAR gives the center of the slice, while DICOM gives the center of
 * its top-left voxel. For a head-first supine (HFS) patient:
 *
 *   center = (rl, ap, fh)    // reordered to DICOM x, y, z
 *   IPP = center
 *       - rowDir * colSpacing * (columns - 1) / 2
 *       - colDir * rowSpacing * (rows - 1) / 2
 *
 * rowDir and colDir are the two halves of ImageOrientationPatient, calculated
 * from the angles and the PAR "slice orientation" field. For PAR V4.0 and
 * older, dcm2niix uses columns / 2 and rows / 2 instead, a half-voxel
 * difference that its source marks as a guess.
 *
 * Which (0020,0032): the standard Image Position (Patient), calculated from
 * PAR image offcentre, not read from either per-frame sequence. For a
 * multi-stack file, compare it with the private (2005,140F) position: there
 * the public (0020,9113) positions can be synthetic (1 mm steps along the
 * first stack's normal) and are not the real slice locations. The private
 * position is the outer corner of the top-left pixel, half a pixel (using the
 * private PixelSpacing) before the public one along the row and the column
 * direction; confirmed on two Philips files.
 *
 * V4 offcentre order: some PAR V4 files store image offcentre as (rl,ap,fh).
 *
 * Stacks: PAR V4 to V4.2 has no stack column. For multi-stack files, group the
 * image lines by angulation and offcentre. Angulation alone can't separate
 * parallel stacks. Then, for each group:
 *   (2001,102D) = number of slices in the group
 *   (2001,1035) = number of the group's first slice in the slice numbering
 *                 of the whole acquisition (1-based), which is its first
 *                 frame only when the frames are stored stack by stack
 *   (0020,9056) Stack ID of each frame = the group's 1-based index
 *
 * @see https://github.com/nipy/nibabel/blob/master/nibabel/parrec.py
 * @see https://github.com/rordenlab/dcm2niix/blob/master/console/nii_dicom.cpp
 * @see https://github.com/rordenlab/dcm2niix/blob/master/PARREC/README.md
 */

const IMAGING_DD_001 = '2001:Philips Imaging DD 001';
const MR_IMAGING_DD_001 = '2005:Philips MR Imaging DD 001';

/**
 * Scanner XYZ to patient LPS, per patient position. Scanner x is RL (to the
 * left of a head first supine patient), y is AP (to posterior) and z is FH
 * (to head), so HFS is the identity.
 */
const SCANNER_TO_PATIENT: Record<string, number[]> = {
  HFS: [1, 1, 1],
  HFP: [-1, -1, 1],
  FFS: [-1, 1, -1],
  FFP: [1, -1, -1],
};

/** The in-plane row and column of a stack before angulation, by view axis. */
const BASE_PLANE: Record<string, [vec3, vec3]> = {
  // transverse: row to the left, column to posterior
  FH: [vec3.fromValues(1, 0, 0), vec3.fromValues(0, 1, 0)],
  // sagittal: row to posterior, column to feet
  RL: [vec3.fromValues(0, 1, 0), vec3.fromValues(0, 0, -1)],
  // coronal: row to the left, column to feet
  AP: [vec3.fromValues(1, 0, 0), vec3.fromValues(0, 0, -1)],
};

function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

/** A private element by creator block, or by its hex alias. */
function privateValue(item, blockKey: string, element: string, hex: string) {
  const block = item?.[blockKey];
  const value = block ? block[element] : item?.[hex];
  return first(value);
}

function privateNumber(item, blockKey, element, hex) {
  const value = privateValue(item, blockKey, element, hex);
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function stackSequence(dataset) {
  const sequence = dataset?.[IMAGING_DD_001]?.x5F ?? dataset?.['2001105F'];
  // A one-item sequence is naturalized as an array-like item, not an Array.
  const items = sequence?.length ? Array.from(sequence) : undefined;
  return items?.length ? items : undefined;
}

/** The (0020,9056) Stack ID of a frame, as a number. */
function frameStackId(dataset, frameNumber: number) {
  const frameItem =
    dataset?.PerFrameFunctionalGroupsSequence?.[frameNumber - 1];
  const content = frameItem?.FrameContentSequence;
  const stackId = Number(first(first(content)?.StackID));
  return Number.isInteger(stackId) ? stackId : undefined;
}

/**
 * The stack item of `frameNumber`. The frame's Stack ID (0020,9056) n is item
 * n of the Stack Sequence: the frames of a stack need not be consecutive (a
 * survey can store its frames as stacks 1, 2, 3, 1, 1). With no Stack ID, the
 * frames are taken to be in stack order, so (2001,1035) Stack Slice Number,
 * the stack's first slice in the slice numbering of the whole acquisition,
 * is its first frame.
 */
function stackForFrame(dataset, stacks, frameNumber: number) {
  const stackId = frameStackId(dataset, frameNumber);
  if (stackId !== undefined) {
    return stacks[stackId - 1];
  }
  return stacks.find((item) => {
    const start = privateNumber(item, IMAGING_DD_001, 'x35', '20011035');
    const count = privateNumber(item, IMAGING_DD_001, 'x2D', '2001102D');
    /** evaluate boolean expression for matching entry for the given frameNumber.  For
     * the match, the find will return the full entry, or undefined if no matches. */
    return (
      start !== undefined &&
      count !== undefined &&
      frameNumber >= start &&
      start + count > frameNumber
    );
  });
}

/**
 * The rotation of a stack in scanner coordinates: about RL, then AP, then FH
 * (R = Rx(RL) * Ry(AP) * Rz(FH)), angles in degrees.
 */
export function stackRotation(ap: number, fh: number, rl: number): mat4 {
  const toRad = Math.PI / 180;
  const rotation = mat4.fromXRotation(mat4.create(), rl * toRad);
  mat4.rotateY(rotation, rotation, ap * toRad);
  mat4.rotateZ(rotation, rotation, fh * toRad);
  return rotation;
}

/**
 * The ImageOrientationPatient of `frameNumber` from the Philips stack it
 * belongs to, or undefined when the dataset has no usable stack geometry
 * for the frame.
 */
export function philipsStackOrientation(
  dataset,
  frameNumber: number
): number[] | undefined {
  const stacks = stackSequence(dataset);
  if (!stacks) {
    return;
  }
  const stack = stackForFrame(dataset, stacks, frameNumber);
  if (!stack) {
    return;
  }
  const ap = privateNumber(stack, MR_IMAGING_DD_001, 'x71', '20051071');
  const fh = privateNumber(stack, MR_IMAGING_DD_001, 'x72', '20051072');
  const rl = privateNumber(stack, MR_IMAGING_DD_001, 'x73', '20051073');
  if (ap === undefined || fh === undefined || rl === undefined) {
    return;
  }
  /** view axis is the axis normal to the plane. */
  const viewAxis = String(
    privateValue(stack, MR_IMAGING_DD_001, 'x81', '20051081') ?? 'FH'
  ).trim();
  const base = BASE_PLANE[viewAxis];
  const patientPosition = String(
    first(dataset.PatientPosition) ?? 'HFS'
  ).trim();

  const flip = SCANNER_TO_PATIENT[patientPosition];

  if (!base || !flip) {
    return;
  }

  const rotation = stackRotation(ap, fh, rl);
  const toPatient = mat4.fromScaling(
    mat4.create(),
    vec3.fromValues(flip[0], flip[1], flip[2])
  );

  const transform = mat4.multiply(mat4.create(), toPatient, rotation);
  const row = vec3.transformMat4(vec3.create(), base[0], transform);
  const column = vec3.transformMat4(vec3.create(), base[1], transform);
  const rcvalues = [...row, ...column].map(Number);
  return rcvalues;
}
