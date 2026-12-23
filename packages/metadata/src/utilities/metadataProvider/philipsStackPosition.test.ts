import { DicomMetaDictionary } from '@dcmjs-org/core';
import { combineFrameInstance } from './combineFrameInstance';

const { naturalizeDataset } = DicomMetaDictionary;

// The user experience must have this: a Philips multi-stack MR whose public
// Plane Position Sequence is synthetic places each frame at the private
// (2005,140F) position, moved half a pixel to the pixel center; a file where
// the two only differ by that half pixel keeps the public position.
describe('combineFrameInstance Philips private position', () => {
  // The private position is the outer corner of the top-left pixel.
  const frameItem = (publicPosition, privatePosition, pixelSpacing, uid) => ({
    '00209113': {
      vr: 'SQ',
      Value: [{ '00200032': { vr: 'DS', Value: publicPosition } }],
    },
    '20050014': { vr: 'LO', Value: ['Philips MR Imaging DD 005'] },
    '2005140F': {
      vr: 'SQ',
      Value: [
        {
          '00080018': { vr: 'UI', Value: [uid] },
          '00200032': { vr: 'DS', Value: privatePosition },
          '00280030': { vr: 'DS', Value: pixelSpacing },
        },
      ],
    },
  });
  const stackInstance = (frames, pixelSpacing) =>
    naturalizeDataset({
      '00280008': { vr: 'IS', Value: [frames.length] },
      '20010010': { vr: 'LO', Value: ['Philips Imaging DD 001'] },
      '2001105F': {
        vr: 'SQ',
        Value: [
          {
            '20010010': { vr: 'LO', Value: ['Philips Imaging DD 001'] },
            '20011035': { vr: 'SS', Value: [1] },
            '2001102D': { vr: 'SS', Value: [frames.length] },
          },
        ],
      },
      '52009229': {
        vr: 'SQ',
        Value: [
          {
            '00209116': {
              vr: 'SQ',
              Value: [{ '00200037': { vr: 'DS', Value: [1, 0, 0, 0, 1, 0] } }],
            },
            '00289110': {
              vr: 'SQ',
              Value: [{ '00280030': { vr: 'DS', Value: pixelSpacing } }],
            },
          },
        ],
      },
      '52009230': { vr: 'SQ', Value: frames },
    });
  const expectPosition = (actual, expected) => {
    expect(actual.length).toBe(3);
    expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 6));
  };

  // MRPhilipsMultiframeMultiStack.dcm: public PixelSpacing 1, private 0.375.
  it('uses the private position at the pixel center when the public positions are not the stack geometry', () => {
    const instance = stackInstance(
      [
        frameItem([0, 0, 0], [-0.1875, -0.1875, 0], [0.375, 0.375], '1.2.3.1'),
        frameItem(
          [0, 0, 1],
          [-0.1875, -0.1875, 3.85],
          [0.375, 0.375],
          '1.2.3.2'
        ),
      ],
      [1, 1]
    );

    expectPosition(
      combineFrameInstance(1, instance).ImagePositionPatient,
      [0, 0, 0]
    );
    expectPosition(
      combineFrameInstance(2, instance).ImagePositionPatient,
      [0, 0, 3.85]
    );
    expect(combineFrameInstance(2, instance).PixelSpacing).toEqual([
      0.375, 0.375,
    ]);
  });

  // 4 mm pixels: the private corner is 2.83 mm from the public center.
  it('keeps the public position when the two only differ by half a pixel', () => {
    const instance = stackInstance(
      [
        frameItem([0, 0, 0], [-2, -2, 0], [4, 4], '1.2.3.1'),
        frameItem([0, 0, 4], [-2, -2, 4], [4, 4], '1.2.3.2'),
      ],
      [4, 4]
    );

    expect(combineFrameInstance(2, instance).ImagePositionPatient).toEqual([
      0, 0, 4,
    ]);
    expect(combineFrameInstance(2, instance).PixelSpacing).toEqual([4, 4]);
  });
});
