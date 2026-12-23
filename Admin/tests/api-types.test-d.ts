import type {z} from 'zod';import type * as Wire from '../src/api/generated';import type {Asset,Annotation,Suggestion,captureSchema} from '../src/api/client';
type Equal<A,B>=(<T>()=>T extends A?1:2) extends (<T>()=>T extends B?1:2)?true:false;type Assert<T extends true>=T;
export type AssetParity=Assert<Equal<Asset,Wire.Asset>>;
export type AnnotationParity=Assert<Equal<Annotation,Wire.Annotation>>;
export type SuggestionParity=Assert<Equal<Suggestion,Wire.Suggestion>>;
type Capture=z.infer<typeof captureSchema>;export type CaptureParity=Assert<Equal<Capture,Pick<Wire.CaptureJob,keyof Capture>>>;
