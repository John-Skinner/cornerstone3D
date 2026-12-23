import { vec3 } from 'gl-matrix';
import { philipsStackOrientation } from './philipsStackOrientation';

/**
 * Philips MR private frame position.
 *
 * A Philips enhanced MR keeps a classic copy of each frame's attributes in the
 * private sequence (2005,140F) of its per-frame functional group item. Its
 * ImagePositionPatient is the outer corner of the top-left pixel: half a
 * pixel before the public (0020,9113) position, the center of that pixel,
 * along both the row and the column direction. The private item has its own
 * PixelSpacing, which can differ from the public one.
 *
 * For a multi-stack image, the public positions can be synthetic (each frame
 * 1 mm along the first stack's normal), while the private positions are the
 * real slice locations. So the private position, moved half a pixel to the
 * pixel center, is used when for some frame it is more than `TOLERANCE_MM`
 * away from the public position: then the public positions are not the
 * stack geometry. In any other file the two agree, and the public position
 * is kept.
 */

const MR_IMAGING_DD_005 = '2005:Philips MR Imaging DD 005';
const IMAGING_DD_001 = '2001:Philips Imaging DD 001';
const TOLERANCE_MM = 1;

const usePrivateCache = new WeakMap();

type Point = [number, number, number];

/** `length` finite numbers, kept in double precision. */
function toNumbers(value, length: number): number[] | undefined {
  if (!(value?.length >= length)) {
    return;
  }
  const numbers = Array.from({ length }, (_, i) => Number(value[i]));
  return numbers.every(Number.isFinite) ? numbers : undefined;
}

function first(sequence) {
  return sequence?.length ? sequence[0] : undefined;
}

function frameItem(dataset, frameNumber: number) {
  return dataset.PerFrameFunctionalGroupsSequence?.[frameNumber - 1];
}

function privateItem(item) {
  return first(item?.[MR_IMAGING_DD_005]?.x0F) ?? first(item?.['2005140F']);
}

/** The public (0020,9113) ImagePositionPatient of a frame. */
function publicPosition(dataset, frameNumber: number) {
  const item = frameItem(dataset, frameNumber);
  return toNumbers(
    first(item?.PlanePositionSequence)?.ImagePositionPatient,
    3
  ) as Point | undefined;
}

/** The orientation of a frame: its Philips stack's, else the public one. */
function frameOrientation(dataset, frameNumber: number) {
  const stackOrientation = philipsStackOrientation(dataset, frameNumber);
  if (stackOrientation) {
    return stackOrientation;
  }
  const shared = first(dataset.SharedFunctionalGroupsSequence);
  const orientationItem =
    first(frameItem(dataset, frameNumber)?.PlaneOrientationSequence) ??
    first(shared?.PlaneOrientationSequence);
  return toNumbers(
    orientationItem?.ImageOrientationPatient ?? dataset.ImageOrientationPatient,
    6
  );
}

/**
 * The private (2005,140F) position of a frame, moved half a pixel along the
 * row and the column direction to the center of the top-left pixel.
 */
function privatePosition(dataset, frameNumber: number): Point | undefined {
  const item = privateItem(frameItem(dataset, frameNumber));
  const corner = toNumbers(item?.ImagePositionPatient, 3);
  const orientation = frameOrientation(dataset, frameNumber);
  const shared = first(dataset.SharedFunctionalGroupsSequence);
  const spacing =
    toNumbers(item?.PixelSpacing, 2) ??
    toNumbers(
      first(frameItem(dataset, frameNumber)?.PixelMeasuresSequence)
        ?.PixelSpacing,
      2
    ) ??
    toNumbers(first(shared?.PixelMeasuresSequence)?.PixelSpacing, 2);
  if (!corner || !orientation || !spacing) {
    return;
  }
  // PixelSpacing is [between rows, between columns]: one step along the row
  // direction is one column spacing.
  const [rowSpacing, columnSpacing] = spacing;
  const halfPixel = vec3.create();
  vec3.scaleAndAdd(
    halfPixel,
    halfPixel,
    orientation.slice(0, 3) as Point,
    columnSpacing / 2
  );
  vec3.scaleAndAdd(
    halfPixel,
    halfPixel,
    orientation.slice(3, 6) as Point,
    rowSpacing / 2
  );
  return [0, 1, 2].map((i) => corner[i] + halfPixel[i]) as Point;
}

function hasStacks(dataset) {
  return Boolean(
    dataset?.[IMAGING_DD_001]?.x5F?.length || dataset?.['2001105F']?.length
  );
}

/** Whether the public positions of this dataset are not the private ones. */
function usePrivatePositions(dataset): boolean {
  if (usePrivateCache.has(dataset)) {
    return usePrivateCache.get(dataset);
  }
  let result = false;
  const frames = Number(dataset.NumberOfFrames);
  if (hasStacks(dataset) && frames > 1) {
    for (let frameNumber = 1; frameNumber !== frames + 1; frameNumber++) {
      const privateValue = privatePosition(dataset, frameNumber);
      const publicValue = publicPosition(dataset, frameNumber);
      if (
        privateValue &&
        publicValue &&
        vec3.distance(privateValue, publicValue) > TOLERANCE_MM
      ) {
        result = true;
        break;
      }
    }
  }
  usePrivateCache.set(dataset, result);
  return result;
}

/**
 * The ImagePositionPatient of `frameNumber` from the Philips private
 * (2005,140F) sequence, at the pixel center, when this dataset's public
 * positions are not the stack geometry; otherwise undefined.
 */
export function philipsStackPosition(
  dataset,
  frameNumber: number
): number[] | undefined {
  if (!usePrivatePositions(dataset)) {
    return;
  }
  return privatePosition(dataset, frameNumber);
}

function singleNumber(value) {
  const number = Number(Array.isArray(value) ? value[0] : value);
  return value !== undefined &&
    value !== null &&
    value !== '' &&
    Number.isFinite(number)
    ? number
    : undefined;
}

/**
 * The PixelSpacing, SliceThickness and SpacingBetweenSlices of `frameNumber`
 * from the Philips private (2005,140F) sequence, when this dataset uses the
 * private positions: the public Pixel Measures of such a file can be
 * synthetic too (1 mm, where the private item says 0.375 mm). Otherwise
 * undefined.
 */
export function philipsStackSpacing(
  dataset,
  frameNumber: number
): { [name: string]: unknown } | undefined {
  if (!usePrivatePositions(dataset)) {
    return;
  }
  const item = privateItem(frameItem(dataset, frameNumber));
  if (!item) {
    return;
  }
  const attributes: { [name: string]: unknown } = {};
  const pixelSpacing = toNumbers(item.PixelSpacing, 2);
  if (pixelSpacing) {
    attributes.PixelSpacing = pixelSpacing;
  }
  for (const name of ['SliceThickness', 'SpacingBetweenSlices']) {
    const value = singleNumber(item[name]);
    if (value !== undefined) {
      attributes[name] = value;
    }
  }
  return Object.keys(attributes).length ? attributes : undefined;
}
