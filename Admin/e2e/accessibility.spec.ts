import {test,expect,type Locator} from '@playwright/test';
import {startService,type Service} from './fixture';

let service:Service;
test.beforeAll(async()=>{service=await startService();});
test.afterAll(async()=>{await service?.stop();});

function luminance(color:string){
 const channels=(color.match(/[\d.]+/g)??[]).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});
 return channels[0]*.2126+channels[1]*.7152+channels[2]*.0722;
}
function contrast(foreground:string,background:string){
 const a=luminance(foreground),b=luminance(background);
 return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
}
async function colors(locator:Locator){
 return await locator.evaluate(element=>{
  const alpha=(value:string)=>{
   const parts=(value.match(/[\d.]+/g)??[]).map(Number);
   return parts.length>3?parts[3]:1;
  };
  const findBackground=(start:Element|null)=>{
   let node=start;
   while(node){
    const candidate=getComputedStyle(node).backgroundColor;
    if(alpha(candidate)>0)return candidate;
    node=node.parentElement;
   }
   return getComputedStyle(document.body).backgroundColor;
  };
  const background=findBackground(element);
  const outlineBackground=findBackground(element.parentElement);
  const style=getComputedStyle(element as HTMLElement);
  return {color:style.color,background,outlineBackground,outlineStyle:style.outlineStyle,outlineWidth:parseFloat(style.outlineWidth),outlineColor:style.outlineColor};
 });
}
async function expectContrast(locator:Locator,minimum=4.5){
 const measured=await colors(locator);
 expect(contrast(measured.color,measured.background),await locator.evaluate(element=>element.outerHTML.slice(0,120))).toBeGreaterThanOrEqual(minimum);
}
async function expectVisibleFocus(locator:Locator){
 const measured=await colors(locator);
 expect(measured.outlineStyle).toBe('solid');
 expect(measured.outlineWidth).toBeGreaterThanOrEqual(2);
 expect(contrast(measured.outlineColor,measured.outlineBackground)).toBeGreaterThanOrEqual(3);
}

for(const width of [360,899,900,1280])for(const theme of ['light','dark'] as const)test(`keyboard layout, contrast and focus ${width} ${theme}`,async({page},info)=>{
 await page.setViewportSize({width,height:1000});
 await page.emulateMedia({colorScheme:theme});
 await page.goto(service.origin+'/admin/');
 await page.keyboard.press('Tab');
 const token=page.getByLabel('Admin token',{exact:true});
 await expect(token).toBeFocused();
 await expectVisibleFocus(token);
 for(const locator of [
  page.getByRole('heading',{name:'Asset Nexus',exact:true}),
  page.locator('main.login .eyebrow'),
  page.locator('label[for="admin-token"]'),
  page.locator('main.login small'),
  token,
  page.getByRole('button',{name:'Connect',exact:true}),
 ])await expectContrast(locator);
 await token.fill(service.tokens.admin);
 await page.keyboard.press('Tab');
 const connect=page.getByRole('button',{name:'Connect',exact:true});
 await expect(connect).toBeFocused();
 await expectVisibleFocus(connect);
 await page.keyboard.press('Enter');
 const row=page.getByRole('button',{name:'crate.obj',exact:true});
 await expect(row).toBeVisible();
 for(const locator of [
  page.getByRole('heading',{name:'Asset library',exact:true}),
  page.locator('main .eyebrow'),
  page.getByRole('button',{name:'Add asset',exact:true}),
  row,
  row.locator('small'),
 ])await expectContrast(locator);
 await row.focus();
 await page.keyboard.press('Enter');
 await expect(page.getByRole('heading',{name:'crate.obj',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await expectContrast(page.getByRole('heading',{name:'crate.obj',exact:true}));
 if(width<900){
  await expect(page.getByRole('button',{name:'Back to library',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Back to library',exact:true}).focus();
  await page.keyboard.press('Enter');
  await expect(row).toBeFocused();
 }
 await page.screenshot({path:info.outputPath(`admin-${width}-${theme}.png`),fullPage:true});
});

test('keyboard dialog focus restoration, fixed camera alternatives and missing media keep annotation and review usable',async({page},info)=>{
 await page.setViewportSize({width:1280,height:1000});
 await page.goto(service.origin+'/admin/');
 await page.getByLabel('Admin token',{exact:true}).fill(service.tokens.admin);
 await page.keyboard.press('Enter');
 const add=page.getByRole('button',{name:'Add asset',exact:true});
 await expect(add).toBeVisible();
 await add.focus();
 await page.keyboard.press('Enter');
 const dialog=page.getByRole('dialog');
 await expect(dialog).toBeVisible();
 expect(await page.evaluate(()=>!!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
 for(let index=0;index<3;index++)await page.keyboard.press('Tab');
 expect(await page.evaluate(()=>!!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
 await page.keyboard.press('Escape');
 await expect(dialog).toHaveCount(0);
 await expect(add).toBeFocused();
 const crate=page.getByRole('button',{name:'crate.obj',exact:true});
 await crate.focus();
 await page.keyboard.press('Enter');
 const viewer=page.getByTestId('asset-viewer');
 await expect(viewer).toHaveAttribute('data-state','ready');
 const front=page.getByRole('button',{name:'Front',exact:true});
 await front.focus();
 await page.keyboard.press('Enter');
 await expect(viewer).toHaveAttribute('data-view','front');
 await expect(viewer).toHaveAttribute('data-state','ready');
 const right=page.getByRole('button',{name:'Right',exact:true});
 await right.focus();
 await page.keyboard.press('Enter');
 await expect(viewer).toHaveAttribute('data-view','right');
 await expect(viewer).toHaveAttribute('data-state','ready');
 await page.route('**/files/*.png',route=>route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:{code:'NOT_FOUND',message:'Resource not found.',requestId:'test-request'}})}));
 await page.getByRole('button',{name:'picture.png',exact:true}).click();
 await expect(page.getByRole('heading',{name:'picture.png',exact:true})).toBeVisible();
 await expect(viewer).toHaveAttribute('data-state','error');
 await expect(viewer.getByRole('status')).toContainText('Asset bytes unavailable or revision changed.');
 await expect(page.getByRole('heading',{name:'Reviewed catalog annotation',exact:true})).toBeVisible();
 await page.getByLabel('Reviewed tags').fill('missing-media-still-editable');
 await page.getByRole('button',{name:'Save annotation',exact:true}).click();
 await expect(page.getByText('Annotation version 1',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 await expect(page.getByRole('heading',{name:'AI suggestions',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Library',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Asset library',exact:true})).toBeVisible();
 await page.screenshot({path:info.outputPath('missing-media-annotation.png'),fullPage:true});
});
