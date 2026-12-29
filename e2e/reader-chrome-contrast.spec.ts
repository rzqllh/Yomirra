import {test,expect} from "./fixtures";
import Redis from "ioredis";
import {randomUUID} from "node:crypto";
import {redisKeyNamespace} from "../src/server/lib/cache/redis-key-scope";
import {getSourceCacheKey} from "../src/server/lib/cache/source-cache-key";
import {sourceContentCacheScope} from "../src/shared/sources/content-policy";
import {sourceRegistry} from "../src/shared/sources/source-registry";

test.use({serviceWorkers:"block",reducedMotion:"reduce"});
// Reader acceptance must pass on the first attempt, not hide a WebKit race.
test.describe.configure({retries:0});
// Solid 80x120 PNG, matching declared chapter metadata. A 1x1 image
// changes the measured virtual page height on decode and moves the scroll anchor.
const fixtureImage=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAFAAAAB4AQAAAABNlUhbAAAAGklEQVR42mP8zwADTAyjzFHmKHOUOcrEYAIAkioB78sU6ikAAAAASUVORK5CYII=","base64");
// Exercise the actual ReaderView/ReaderShell with disposable Redis
// fixtures. No upstream requests, public user data or production cache writes.
for(const [background,appTheme,width,mode,paletteTransition] of [
  ["mist","dark",320,"paged",false],
  ["black","light",393,"paged",false],
  ["deepLagoon","light",1440,"paged",false],
  ["black","dark",393,"vertical",false],
  ["mist","dark",320,"paged",true],
] as const){
  test("reader chrome contrast: "+background+" / "+width+" / "+mode+(paletteTransition?" / palette transition":""),async({page,baseURL})=>{
    const redisUrl=process.env.REDIS_URL;
    const host=redisUrl?new URL(redisUrl).hostname:"";
    test.skip(!(process.env.CI==="true"||process.env.E2E_ISOLATED_REDIS==="1")||
      process.env.E2E_PRODUCTION_BUILD!=="1"||!baseURL||
      !["localhost","127.0.0.1"].includes(new URL(baseURL).hostname)||!["redis","localhost","127.0.0.1"].includes(host),
      "Requires a local production build with disposable Redis for reader fixtures");
    test.setTimeout(60000);
    if(paletteTransition) await page.emulateMedia({reducedMotion:"no-preference"});
    const redis=new Redis(redisUrl!,{
      maxRetriesPerRequest:1,
      connectTimeout:2000,
      ...(redisKeyNamespace?{keyPrefix:redisKeyNamespace}:{}),
    });
    const id=randomUUID(),chapter=randomUUID(),before=randomUUID(),after=randomUUID();
    const title="Reader contrast fixture";
    const longList = width === 393 && mode === "paged";
    const currentNumber = longList ? 49 : 2;
    const total = longList ? 82 : 3;
    const entries = Array.from({ length: total }, (_, index) => {
      const number = total - index;
      const chapterId = [before, chapter, after][number - currentNumber + 1] ?? randomUUID();
      return { id: chapterId, mangaId: id, title: "Chapter " + number, number, date: "2026-01-01", isLocked: false, scanlationGroupIds: [] };
    });
    const detail={id,title,format:"manga",contentRating:"safe",isNsfw:false,coverUrl:"",description:"Fixture",genres:[],status:"ONGOING"};
    // Ordinary chapter fixture: the app intentionally classifies 1-2 page manga releases as notices.
    const pages={chapterId:chapter,attribution:{sourceName:"MangaDex",sourceUrl:"https://mangadex.org/chapter/"+chapter,scanlationGroups:[]},pages:Array.from({length:mode==="vertical"?8:4},(_,index)=>({index:index+1,url:"https://example.test/fixture-"+index+".png",width:80,height:120}))};
    const nextPages={...pages,chapterId:after,attribution:{...pages.attribution,sourceUrl:"https://mangadex.org/chapter/"+after}};
    const scope=sourceContentCacheScope();
    const mangadexSource=sourceRegistry.find((item)=>item.id==="mangadex")!;
    const key=(op:string,params:string)=>getSourceCacheKey(mangadexSource,op,`${scope}:${params}`);
    const fixtures=[
      [key("manga",id),detail],
      [key("chapters-attributed-v1",id),entries],
      [key("pages-attributed-v1",JSON.stringify([id,chapter])),pages],
      [key("pages-attributed-v1",JSON.stringify([id,after])),nextPages],
    ] as const;
    const removalsKey="mangadex:reader-removals:v1";
    let seededRemovals=false;
    try{
      // Liveness alone does not connect the server's lazy cache client.
      const readiness = await page.request.get("/api/health", { maxRedirects: 0 });
      await expect(readiness).toBeOK();
      expect((await readiness.json()).redis).toMatch(/^(ok|slow)$/);
      seededRemovals=await redis.set(removalsKey,JSON.stringify({works:[],chapters:[],groups:[]}),"EX",300,"NX")==="OK";
      expect(seededRemovals,"requires a disposable Redis removal registry").toBe(true);
      const expiresAt=Date.now()+300000;
      for(const [k,data] of fixtures) await redis.setex(k,300,JSON.stringify({data,expiresAt}));
    await page.setViewportSize({width,height:width>=768?900:720});
    await page.context().addCookies([{name:"yomirra-source-languages",value:"id,en",url:baseURL!},{name:"yomirra-data-saver",value:"false",url:baseURL!}]);
    await page.addInitScript(({bg,theme,readingMode})=>{
      localStorage.setItem("theme",theme);
      localStorage.setItem("yomirra-settings",JSON.stringify({state:{accentPalette:"kitsune-gold"},version:7}));
      localStorage.setItem("yomirra-onboarding",JSON.stringify({state:{hasCompletedOnboarding:true,_hasHydrated:true},version:0}));
      localStorage.setItem("manga-reader-settings",JSON.stringify({state:{preferences:{background:bg,readingMode,keepScreenAwake:false,showPageProgress:true},isDesktopPanelOpen:false},version:0}));
    },{bg:background,theme:appTheme,readingMode:mode});
    await page.route("**/api/proxy/image?**",route=>route.fulfill({contentType:"image/png",body:fixtureImage}));
    await page.route("**/api/sources/mangadex/manga/"+id+"/chapters/"+chapter+"/pages?**",route=>route.fulfill({contentType:"application/json",body:JSON.stringify({data:pages})}));
    await page.route("**/api/sources/mangadex/manga/"+id+"/chapters/"+after+"/pages?**",route=>route.fulfill({contentType:"application/json",body:JSON.stringify({data:nextPages})}));
    await page.route("https://example.test/**",route=>route.fulfill({contentType:"image/png",body:fixtureImage}));
    await page.goto("/manga/mangadex/"+id+"/read/"+chapter);
    const reader=page.getByRole("main").locator(".reader-contrast-scope");
    const header=reader.locator("header.reader-chrome-surface");
    const dock=reader.getByRole("group",{name:"Kontrol pembaca"});
    await expect(header.getByText(title,{exact:true})).toBeVisible({timeout:20000});
    await expect(dock).toBeVisible();
    await expect(dock.getByRole("button",{name:"Chapter berikutnya"})).toBeEnabled();
    const measurements=async(switchPalette=false)=>reader.evaluate(async(root,switchPalette)=>{
      function rgb(value:string){
        const c=document.createElement("canvas");c.width=c.height=1;
        const ctx=c.getContext("2d")!;ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1);
        return Array.from(ctx.getImageData(0,0,1,1).data);
      }
      function lum(v:number[]){const a=v.slice(0,3).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);return .2126*a[0]+.7152*a[1]+.0722*a[2];}
      function ratio(a:number[],b:number[]){return (Math.max(lum(a),lum(b))+.05)/(Math.min(lum(a),lum(b))+.05);}
      const items=Array.from(root.querySelectorAll("header.reader-chrome-surface,.yomirra-reader-dock"));
      if(switchPalette){
        if(!matchMedia("(prefers-reduced-motion: no-preference)").matches || !root.classList.replace("light","dark")){
          throw new Error("Palette regression requires normal motion and an initially light reader");
        }
        // Settle the dark starting palette even when the original CSS transitions are present.
        for(const item of items) item.getBoundingClientRect();
        const paletteElements=items.flatMap(item=>[item,...item.querySelectorAll(".reader-chrome-control")]);
        await Promise.all(paletteElements.flatMap(el=>el.getAnimations().map(animation=>animation.finished)));
        if(!root.classList.replace("dark","light")) throw new Error("Dark reader palette changed before sampling");
        // Read the first light styles in this callback, before another frame can advance transitions.
      }
      return items.map(el=>{
        const style=getComputedStyle(el),bg=rgb(style.backgroundColor),rect=el.getBoundingClientRect();
        const text=[...el.querySelectorAll(".reader-chrome-primary,.reader-chrome-muted")].map(x=>({
          name:x.textContent?.trim(),
          ratio:ratio(rgb(getComputedStyle(x).color),bg),
        }));
        const controls=[...el.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].map(x=>{
          const s=getComputedStyle(x),b=rgb(s.backgroundColor),r=x.getBoundingClientRect();
          return {name:x.getAttribute("aria-label") ?? x.textContent?.trim(),ratio:ratio(rgb(s.color),b[3]===255?b:bg),width:r.width,height:r.height};
        });
        return {alpha:bg[3],filter:style.backdropFilter||"none",left:rect.left,right:rect.right,text,controls,viewport:innerWidth};
      });
    },switchPalette);
    if(paletteTransition){
      const values=await measurements(true);
      expect(values).toHaveLength(2);
      const [headerValues,dockValues]=values;
      const titleContrast=headerValues.text.find(entry=>entry.name===title);
      expect(titleContrast?.ratio,"Reader title contrast on the palette switch").toBeGreaterThanOrEqual(4.5);
      for(const [surface,names] of [
        [headerValues,["Simpan ke Library"]],
        [dockValues,["Chapter sebelumnya","Daftar chapter","Chapter berikutnya","Pengaturan pembaca"]],
      ] as const){
        for(const name of names){
          const control=surface.controls.find(entry=>entry.name===name);
          expect(control?.ratio,name+" contrast on the palette switch").toBeGreaterThanOrEqual(4.5);
        }
      }
      return;
    }
    for(const backdrop of ["#000000","#ffffff"]){
      // The real chrome is rendered above this controlled image/canvas
      // backdrop; no claim that a provider image is being fetched live.
      await reader.evaluate((el,color)=>(el as HTMLElement).style.backgroundColor=color,backdrop);
      const values=await measurements();expect(values).toHaveLength(2);
      for(const v of values){
        expect(v.alpha).toBe(255);expect(v.filter).toBe("none");
        expect(v.left).toBeGreaterThanOrEqual(0);expect(v.right).toBeLessThanOrEqual(v.viewport+1);
        for(const entry of v.text)expect(entry.ratio).toBeGreaterThanOrEqual(4.5);
        for(const c of v.controls){expect(c.ratio).toBeGreaterThanOrEqual(4.5);expect(c.width).toBeGreaterThanOrEqual(43.5);expect(c.height).toBeGreaterThanOrEqual(43.5);}
      }
    }
    await reader.evaluate(el => (el as HTMLElement).style.removeProperty("background-color"));
    await expect(reader).toHaveAttribute("data-canvas", background);
    await expect(reader).toHaveCSS("background-color", {
      black: "rgb(0, 0, 0)", mist: "rgb(238, 240, 245)", deepLagoon: "rgb(0, 49, 53)",
    }[background]);
    await header.getByRole("button",{name:"Simpan ke Library"}).click();
    await expect(header.getByRole("button",{name:"Hapus dari Library"})).toHaveAttribute("aria-pressed","true");
    for(const v of await measurements())for(const c of v.controls)expect(c.ratio).toBeGreaterThanOrEqual(4.5);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
    const controlsFit = await dock.evaluate((element) => {
      const frame = element.getBoundingClientRect();
      return Array.from(element.querySelectorAll("button, input")).every((control) => {
        const rect = control.getBoundingClientRect();
        return rect.top >= frame.top - 1 && rect.bottom <= frame.bottom + 1;
      });
    });
    expect(controlsFit).toBe(true);
    await page.screenshot({path:test.info().outputPath("reader-"+background+"-"+mode+".png"),scale:"css"});
    if(mode==="paged"){
      const tap=reader.getByRole("button",{name:"Buka menu baca"});
      await tap.click();await expect(header).toHaveCount(0);await expect(dock).toHaveCount(0);
      await tap.click();await expect(header).toBeVisible();await expect(dock).toBeVisible();
      if (width === 393 && background === "black") {
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await dock.getByRole("button", { name: "Daftar chapter" }).click();
        const dialog = page.getByRole("dialog", { name: "Daftar chapter" });
        await expect(dialog).toBeVisible();
        await expect(page.getByText("Disimpan ke Library", { exact: true })).toHaveCount(0);
        const current = dialog.getByRole("button", { name: "Chapter 49, sedang dibaca" });
        await expect(current).toHaveCSS("background-color", "rgb(244, 184, 0)");
        await expect(current).toHaveCSS("color", "rgb(22, 22, 27)");
        expect((await current.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        const centered = async () => {
          await expect(current).toBeInViewport({ ratio: 1 });
          await expect.poll(() => current.evaluate(button => {
            const container = button.closest(".reader-sheet-body")!;
            const viewport = container.getBoundingClientRect();
            const rect = button.getBoundingClientRect();
            return Math.abs((rect.top + rect.bottom - viewport.top - viewport.bottom) / 2);
          })).toBeLessThan(2);
        };
        await centered();
        await dialog.getByRole("button", { name: "Urutkan baru ke lama" }).click();
        await centered();
        const search = dialog.getByRole("textbox", { name: "Cari nomor atau judul chapter" });
        await search.fill("82");
        await expect(dialog.getByRole("button", { name: "Chapter 82", exact: true })).toBeInViewport();
        await search.fill("");
        await centered();
        await search.blur();
        await page.screenshot({ path: test.info().outputPath("reader-chapters.png"), scale: "css" });
        const handle = dialog.getByTestId("reader-panel-drag-handle");
        await expect(handle).toBeInViewport();
        await expect.poll(async () => (await handle.boundingBox())?.y ?? 9999).toBeLessThan(550);
        const box = await handle.boundingBox();
        expect(box).not.toBeNull();
        const x = box!.x + box!.width / 2, y = box!.y + box!.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + 130, { steps: 12 });
        await expect.poll(async () => (await handle.boundingBox())?.y ?? 0).toBeGreaterThan(box!.y + 40);
        await page.mouse.up();
        await expect(dialog).toHaveCount(0);
        await dock.getByRole("button", { name: "Daftar chapter" }).click();
        await centered();
        await current.click();
        await expect(dialog).toHaveCount(0);
        await dock.getByRole("button", { name: "Pengaturan pembaca" }).click();
        const settings = page.getByRole("dialog", { name: "Pengaturan pembaca" });
        await expect(settings).toBeInViewport();
        await expect(settings.getByRole("button", { name: "Semua komik" })).toHaveAttribute("aria-pressed", "true");
        await expect(settings.locator(".reader-swatch")).toHaveCount(4);
        const picker = settings.getByRole("group", { name: "Latar bacaan" });
        const oled = picker.getByRole("button", { name: "Hitam OLED" });
        await expect(oled).toHaveAttribute("aria-pressed", "true");
        await expect(oled).toHaveCSS("background-color", "rgb(244, 184, 0)");
        await expect(oled).toHaveCSS("color", "rgb(22, 22, 27)");
        expect(await settings.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
        await page.screenshot({ path: test.info().outputPath("reader-settings.png"), scale: "css" });
        await picker.getByRole("button", { name: "Terang (Mist)" }).click();
        await expect(reader).toHaveCSS("background-color", "rgb(238, 240, 245)");
        await settings.getByRole("button", { name: "Khusus judul ini" }).click();
        await picker.getByRole("button", { name: "Laguna gelap" }).click();
        await expect(reader).toHaveCSS("background-color", "rgb(0, 49, 53)");
        await settings.getByRole("button", { name: "Semua komik" }).click();
        await expect(picker.getByRole("button", { name: "Terang (Mist)" })).toHaveAttribute("aria-pressed", "true");
        await expect(reader).toHaveCSS("background-color", "rgb(0, 49, 53)");
        await settings.getByRole("button", { name: "Atur ulang ke default" }).click();
        await expect(reader).toHaveCSS("background-color", "rgb(238, 240, 245)");
      }
    }else{
      const end=reader.locator("[data-reader-end-controls]");
      await expect.poll(()=>reader.locator(".reader-page-container img").first().evaluate((img:HTMLImageElement)=>[img.naturalWidth,img.naturalHeight])).toEqual([80,120]);
      await end.scrollIntoViewIfNeeded();await expect(end).toBeInViewport();await expect(dock).toHaveCount(0);
      await expect(reader.getByTestId("reader-page-scrubber")).toHaveCount(0);
      // Settle the actual virtual layout before starting another movement.
      // WebKit may defer compensation of virtual row measurements.
      const position=()=>end.evaluate(async card=>{
        const read=()=>({y:window.scrollY,top:card.getBoundingClientRect().top,height:document.documentElement.scrollHeight});
        const first=read();
        // Observe a quiet 200ms window, not just two frames in the middle of momentum.
        await new Promise<void>(resolve=>setTimeout(resolve,200));
        const last=read();
        return {...last,stable:Math.abs(first.y-last.y)<=1&&Math.abs(first.top-last.top)<=1&&first.height===last.height};
      });
      await expect.poll(async()=>{const p=await position();return p.stable&&p.y>60;},{message:"End-card layout must settle before header intent"}).toBe(true);
      // Explicit keyboard toggle must still expose header at chapter end.
      if(!await header.isVisible())await page.keyboard.press("m");
      await expect(header).toBeVisible();await expect(dock).toHaveCount(0);
      await expect.poll(async()=>{
        const origin=await position();
        return {stable:origin.stable,scrolled:origin.y>60,headerVisible:await header.isVisible()};
      },{timeout:5000,message:"Chapter-end origin must settle with the header visible"}).toEqual({stable:true,scrolled:true,headerVisible:true});
      // Exercise actual upward scroll and verify the viewport moved before
      // checking chrome. A failed navigation is not mislabeled as a chrome bug.
      await page.evaluate(()=>window.scrollTo(0,0));
      await expect.poll(async()=>{const p=await position();return p.stable&&p.y<=1&&p.top>=await page.evaluate(()=>innerHeight);},{message:"Return to top must move and settle outside the end card"}).toBe(true);
      await expect(end).not.toBeInViewport();
      await expect(header).toHaveCount(0);await expect(dock).toHaveCount(0);
      await page.mouse.click(width/2,Math.floor((await page.viewportSize())!.height/2));
      await expect(header).toBeVisible();await expect(dock).toBeVisible();
      await page.mouse.click(width/2,Math.floor((await page.viewportSize())!.height/2));
      await expect(header).toHaveCount(0);await expect(dock).toHaveCount(0);
    }
  }finally{
    try{
      if(seededRemovals) await redis.del(removalsKey,...fixtures.map(([k])=>k));
    }finally{
        await redis.quit();
      }
    }
  });
}
