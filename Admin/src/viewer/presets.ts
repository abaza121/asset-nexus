export const viewport={width:1024,height:1024,dpr:1} as const;
export const cameras={front:[0,0,4],right:[4,0,0],back:[0,0,-4],isometric:[3,2,3],image:[0,0,4]} as const;
export type View=keyof typeof cameras;
export const presets={
 'model-v1':{views:['front','right','back','isometric'] as const,viewport},
 'image-v1':{views:['image'] as const,viewport},
} as const;
export type PresetName=keyof typeof presets;
