import { DicomMetaDictionary } from '@dcmjs-org/core';
import { combineFrameInstance } from './combineFrameInstance';

const { naturalizeDataset } = DicomMetaDictionary;

// The API must do this: the modality fallbacks that dcmjs frameDataset does not
// compute (NM detector position, RTDOSE GridFrameOffsetVector).
describe('combineFrameInstance fallbacks', () => {
  it('gives the NM frame position and orientation from the detector', () => {
    const instance = {
      NumberOfFrames: 3,
      ImageType: ['ORIGINAL\\PRIMARY'],
      SpacingBetweenSlices: 2,
      DetectorInformationSequence: [
        {
          ImagePositionPatient: [1, 2, 3],
          ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
        },
      ],
    };
    const frame = combineFrameInstance(3, instance);

    expect(frame.ImagePositionPatient).toEqual([1, 2, 7]);
    expect(frame.ImageOrientationPatient).toEqual([1, 0, 0, 0, 1, 0]);
    expect(frame.ImageType).toEqual(['ORIGINAL', 'PRIMARY']);
    expect(frame.frameNumber).toBe(3);
    expect(combineFrameInstance(3, instance)).toBe(frame);
    expect(Object.keys(instance)).not.toContain('ImagePositionPatient');
  });

  it('gives the RTDOSE frame position from GridFrameOffsetVector', () => {
    const instance = {
      NumberOfFrames: 3,
      ImagePositionPatient: [10, 20, 30],
      ImageOrientationPatient: [0, 1, 0, 0, 0, -1],
      GridFrameOffsetVector: [0, 5, 10],
    };

    expect(combineFrameInstance(3, instance).ImagePositionPatient).toEqual([
      0, 20, 30,
    ]);
  });

  // PS3.3 C.8.8.3.2: the offsets can be the absolute z values (axial only).
  it('gives the RTDOSE frame position from absolute GridFrameOffsetVector values', () => {
    const instance = {
      NumberOfFrames: 3,
      ImagePositionPatient: [0, 0, -100],
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      GridFrameOffsetVector: [-100, -97.5, -95],
    };

    expect(combineFrameInstance(1, instance).ImagePositionPatient).toEqual([
      0, 0, -100,
    ]);
    expect(combineFrameInstance(2, instance).ImagePositionPatient).toEqual([
      0, 0, -97.5,
    ]);
  });

  // OHIF/Viewers#6309: a second call must not move the cached frame again.
  it('returns the same RTDOSE frame position when a frame is combined again', () => {
    const instance = {
      Modality: 'RTDOSE',
      NumberOfFrames: 3,
      ImagePositionPatient: [84.9602, 99.4275, -1461.54],
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      GridFrameOffsetVector: [0, 4, 8],
    };

    combineFrameInstance(2, instance);
    combineFrameInstance(3, instance);
    const position = combineFrameInstance(2, instance).ImagePositionPatient;

    expect(position[2]).toBeCloseTo(-1457.54);
    expect(instance.ImagePositionPatient).toEqual([84.9602, 99.4275, -1461.54]);
  });

  // The user experience must have this: the frames of a US or XA cine with no
  // position stay distinct (OHIF/Viewers#5811, RTSTRUCT contours per frame).
  it('gives [0, 0, frameNumber] to a plain multi-frame frame with no position', () => {
    const instance = naturalizeDataset({
      '00280008': { vr: 'IS', Value: [3] },
      '00080060': { vr: 'CS', Value: ['US'] },
    });

    expect(combineFrameInstance(2, instance).ImagePositionPatient).toEqual([
      0, 0, 2,
    ]);
  });

  // The API must do this: a frame request that is not valid does not throw
  // inside the metadata provider chain.
  it('gives the instance for one frame, and for a frame above NumberOfFrames', () => {
    const single = naturalizeDataset({ '00280008': { vr: 'IS', Value: [1] } });
    const multi = naturalizeDataset({ '00280008': { vr: 'IS', Value: [3] } });

    expect(combineFrameInstance(1, single)).toBe(single);
    expect(combineFrameInstance(4, multi)).toBe(multi);
    expect(combineFrameInstance('2,3', multi).ImagePositionPatient).toEqual([
      0, 0, 2,
    ]);
    // A 0 frame number, as a number or as a string, is frame 1.
    for (const frame of [0, '0']) {
      expect(combineFrameInstance(frame, multi).ImagePositionPatient).toEqual([
        0, 0, 1,
      ]);
    }
  });
});

// The API must do this: a private sequence directly in a functional group item
// is merged, and the private tag aliases of the root stay on the view.
describe('combineFrameInstance private macros', () => {
  const frameGroup = (value) => ({
    vr: 'SQ',
    Value: [
      {
        '20050010': { vr: 'LO', Value: ['Philips MR Imaging DD 005'] },
        '2005100D': { vr: 'DS', Value: [value] },
      },
    ],
  });

  it('keeps the private tag aliases of the root and of the private frame macros', () => {
    const instance = naturalizeDataset({
      '00280008': { vr: 'IS', Value: [2] },
      '70530010': { vr: 'LO', Value: ['Philips PET Private Group'] },
      '70531009': { vr: 'DS', Value: [1.88] },
      '52009229': { vr: 'SQ', Value: [{}] },
      '52009230': {
        vr: 'SQ',
        Value: [{ '00211001': frameGroup(1) }, { '00211001': frameGroup(2) }],
      },
    });

    const frame1 = combineFrameInstance(1, instance);
    const frame2 = combineFrameInstance(2, instance);

    expect(frame1['70531009']).toEqual([1.88]);
    expect(frame2['70531009']).toEqual([1.88]);
    expect(frame1['2005100D']).toEqual([1]);
    expect(frame2['2005100D']).toEqual([2]);
  });
});

// The user experience must have this: each stack of a Philips multi-stack MR
// (for example lumbar discs) gets its own orientation from the private Stack
// Sequence, not the one shared orientation of the functional groups.
describe('combineFrameInstance Philips stack orientation', () => {
  const stackItem = (start, count, ap, fh, rl, viewAxis = 'FH') => ({
    '20010010': { vr: 'LO', Value: ['Philips Imaging DD 001'] },
    '20011035': { vr: 'SS', Value: [start] },
    '2001102D': { vr: 'SS', Value: [count] },
    '20050010': { vr: 'LO', Value: ['Philips MR Imaging DD 001'] },
    '20051071': { vr: 'FL', Value: [ap] },
    '20051072': { vr: 'FL', Value: [fh] },
    '20051073': { vr: 'FL', Value: [rl] },
    '20051081': { vr: 'CS', Value: [viewAxis] },
  });
  const philipsInstance = (patientPosition, stacks) =>
    naturalizeDataset({
      '00280008': { vr: 'IS', Value: [3] },
      '00185100': { vr: 'CS', Value: [patientPosition] },
      '20010010': { vr: 'LO', Value: ['Philips Imaging DD 001'] },
      '2001105F': { vr: 'SQ', Value: stacks },
      '52009229': {
        vr: 'SQ',
        Value: [
          {
            '00209116': {
              vr: 'SQ',
              Value: [{ '00200037': { vr: 'DS', Value: [1, 0, 0, 0, 1, 0] } }],
            },
          },
        ],
      },
      '52009230': { vr: 'SQ', Value: [{}, {}, {}] },
    });
  const expectOrientation = (actual, expected) => {
    expect(actual.length).toBe(6);
    expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 5));
  };

  // Angles and orientation from MRPhilipsMultiframeMultiStack.dcm, stack 1:
  // the shared PlaneOrientationSequence of that file is this stack's.
  it('gives each frame the orientation of its stack', () => {
    const instance = philipsInstance('HFS', [
      stackItem(
        1,
        2,
        -0.9446551203727722,
        -2.1073596477508545,
        19.261825561523438
      ),
      stackItem(3, 1, 0, 0, -30),
    ]);
    const stack1 = [
      0.99918788671493, -0.040148615837, 0.00342259206809, 0.03676707297563,
      0.94318252801895, 0.33023470640182,
    ];

    expectOrientation(
      combineFrameInstance(1, instance).ImageOrientationPatient,
      stack1
    );
    expectOrientation(
      combineFrameInstance(2, instance).ImageOrientationPatient,
      stack1
    );
    expectOrientation(
      combineFrameInstance(3, instance).ImageOrientationPatient,
      [1, 0, 0, 0, Math.cos(Math.PI / 6), -0.5]
    );
  });

  it('applies the angles in scanner coordinates for a feet first patient', () => {
    const instance = philipsInstance('FFS', [stackItem(1, 3, 0, 0, 30)]);

    expectOrientation(
      combineFrameInstance(2, instance).ImageOrientationPatient,
      [-1, 0, 0, 0, Math.cos(Math.PI / 6), -0.5]
    );
  });

  it('keeps the functional group orientation for a frame in no stack', () => {
    const instance = philipsInstance('HFS', [stackItem(1, 2, 0, 0, 30)]);

    expect(combineFrameInstance(3, instance).ImageOrientationPatient).toEqual([
      1, 0, 0, 0, 1, 0,
    ]);
  });
});

// The user experience must have this: a Philips survey stores the frames of
// its orthogonal stacks out of order (Stack IDs 1, 2, 3, 1, 1, as in
// PhilipsSurvey3Stacks.dcm): each frame gets the orientation of the stack
// its Stack ID (0020,9056) names, not of the stack its frame number falls in.
describe('combineFrameInstance Philips stacks by Stack ID', () => {
  const stackItem = (start, count, viewAxis) => ({
    '20010010': { vr: 'LO', Value: ['Philips Imaging DD 001'] },
    '20011035': { vr: 'SS', Value: [start] },
    '2001102D': { vr: 'SS', Value: [count] },
    '20050010': { vr: 'LO', Value: ['Philips MR Imaging DD 001'] },
    '20051071': { vr: 'FL', Value: [0] },
    '20051072': { vr: 'FL', Value: [0] },
    '20051073': { vr: 'FL', Value: [0] },
    '20051081': { vr: 'CS', Value: [viewAxis] },
  });
  const frameItem = (stackId) => ({
    '00209111': {
      vr: 'SQ',
      Value: [{ '00209056': { vr: 'SH', Value: [String(stackId)] } }],
    },
  });

  it('gives each frame the orientation of the stack its Stack ID names', () => {
    const instance = naturalizeDataset({
      '00280008': { vr: 'IS', Value: [5] },
      '00185100': { vr: 'CS', Value: ['HFS'] },
      '20010010': { vr: 'LO', Value: ['Philips Imaging DD 001'] },
      '2001105F': {
        vr: 'SQ',
        Value: [
          stackItem(1, 3, 'RL'),
          stackItem(4, 1, 'AP'),
          stackItem(5, 1, 'FH'),
        ],
      },
      '52009229': { vr: 'SQ', Value: [{}] },
      '52009230': { vr: 'SQ', Value: [1, 2, 3, 1, 1].map(frameItem) },
    });
    const sagittal = [0, 1, 0, 0, 0, -1];
    const coronal = [1, 0, 0, 0, 0, -1];
    const transverse = [1, 0, 0, 0, 1, 0];

    [sagittal, coronal, transverse, sagittal, sagittal].forEach(
      (expected, i) => {
        const actual = combineFrameInstance(
          i + 1,
          instance
        ).ImageOrientationPatient;
        expected.forEach((value, j) => expect(actual[j]).toBeCloseTo(value, 6));
      }
    );
  });
});
