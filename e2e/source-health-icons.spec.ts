import {test,expect} from "./fixtures";
test.use({serviceWorkers:"block",reducedMotion:"reduce"});
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAFAAAAB4AQAAAABNlUhbAAAAGklEQVR42mP8zwADTAyjzFHmKHOUOcrEYAIAkioB78sU6ikAAAAASUVORK5CYII=","base64");
for(const [width,theme] of [[320,"dark"],[1440,"light"]] as const){
  test("source icon and health evidence at "+width+" / "+theme,async({page},info)=>{
    await page.setViewportSize({width,height:900});
    await page.addInitScript(theme=>{
      localStorage.setItem("theme",theme);
      localStorage.setItem("yomirra-onboarding",JSON.stringify({state:{hasCompletedOnboarding:true},version:0}));
    },theme);
    const base={language:"id",description:"Fixture",baseUrl:"https://example.test",version:"1.0.0",isEnabled:true,isInstalled:true,isDynamic:false,isNsfw:false,status:"unknown",capabilities:{popular:true,latest:true,search:true,detail:true,chapters:true,pages:true}};
    const sources=[
      {...base,id:"mangadex",name:"MangaDex Fixture",icon:"https://example.test/fixture-icon.png"},
      {...base,id:"komiku",name:"Komiku Fixture",icon:"https://example.test/missing-icon.png"},
      {...base,id:"asurascans",name:"Staged Fixture",status:"in-dev",icon:""},
      {...base,id:"shinigami",name:"Reader Proof Fixture",icon:""}
    ];
    await page.route("**/api/sources",route=>route.fulfill({json:{data:sources}}));
    await page.route("**/api/sources/health",route=>route.fulfill({json:{data:{
      mangadex:{status:"online",coverage:"catalog",latency:"100 ms",uptime:"100%",checkedAt:new Date().toISOString(),message:"Fixture",evidence:{status:"Unknown",checkedAt:new Date().toISOString(),listingFresh:true,readerFresh:false,origin:"upstream-probe"}},
      komiku:{status:"degraded",latency:"-",uptime:"-",checkedAt:new Date().toISOString(),message:"Fixture probe failed",evidence:{status:"Degraded",checkedAt:new Date().toISOString(),listingFresh:true,readerFresh:false,origin:"upstream-probe"}},
      asurascans:{status:"online",coverage:"page-references",latency:"100 ms",uptime:"100%",checkedAt:new Date().toISOString(),message:"Fixture"},
      shinigami:{status:"online",coverage:"catalog",latency:"100 ms",uptime:"100%",checkedAt:new Date().toISOString(),message:"Fixture",evidence:{status:"Operational",checkedAt:new Date().toISOString(),readerAt:new Date().toISOString(),listingFresh:true,readerFresh:true,origin:"upstream-probe"}}
    }}}));
    await page.route("https://example.test/fixture-icon.png",route=>route.fulfill({contentType:"image/png",body:png}));
    await page.route("https://example.test/missing-icon.png",route=>route.fulfill({status:404,body:""}));
    await page.goto("/sources",{waitUntil:"domcontentloaded"});
    await expect(page.getByTestId("splash-screen")).toHaveCount(0, { timeout: 10_000 });
    const good=page.locator("article").filter({has:page.getByRole("heading",{name:"MangaDex Fixture"})});
    const bad=page.locator("article").filter({has:page.getByRole("heading",{name:"Komiku Fixture"})});
    await expect(good.getByText("Katalog teruji", { exact: true })).toBeVisible();
    await expect(good.locator("details")).not.toHaveAttribute("open", "");
    await good.locator("summary").click();
    await expect(good.getByText("Probe terakhir: Katalog. Gambar reader belum terverifikasi.", { exact: true })).toBeVisible();
    await expect(good.getByText("Gambar sampel teruji", { exact: true })).toHaveCount(0);
    await expect(good.getByText("Reader teruji", { exact: true })).toHaveCount(0);
    const readerProof = page.locator("article").filter({has:page.getByRole("heading",{name:"Reader Proof Fixture",exact:true})});
    await expect(readerProof.getByText("Gambar sampel teruji", { exact: true })).toBeVisible();
    await expect(readerProof.locator("details")).not.toHaveAttribute("open", "");
    await readerProof.locator("summary").click();
    await expect(readerProof.getByText("Probe terakhir: Katalog. Gambar sampel terverifikasi dalam 12 jam terakhir.", { exact: true })).toBeVisible();
    await expect(good.locator("img")).toHaveCSS("opacity","1");
    await expect.poll(()=>good.locator("img").evaluate((el:HTMLImageElement)=>el.naturalWidth)).toBeGreaterThan(0);
    await expect(bad.getByText("KF",{exact:true})).toBeVisible();
    await expect(bad.locator("img")).toHaveCount(0);
    await expect(bad.locator("details")).not.toHaveAttribute("open", "");
    await bad.locator("summary").click();
    await expect(bad.getByText("Fixture probe failed")).toBeVisible();
    const report=bad.getByRole("button",{name:"Laporkan"});
    await expect(report).toBeVisible();
    expect((await report.boundingBox())?.height).toBeGreaterThanOrEqual(43.5);
    const staged=page.locator("article").filter({has:page.getByRole("heading",{name:"Staged Fixture",exact:true})});
    await expect(staged.getByText("Dalam pengembangan",{exact:true})).toBeVisible();
    await expect(staged.getByText("Belum tersedia",{exact:true})).toBeVisible();
    await expect(staged.getByRole("checkbox")).toBeDisabled();
    await expect(staged.getByRole("checkbox")).toBeChecked();
    await expect(staged.getByRole("button",{name:"Buka Jelajah"})).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({path:info.outputPath("source-health-icons.png"),animations:"disabled"});
    if (width === 320) {
      const toggle = bad.getByRole("checkbox", { name: "Tampilkan Komiku Fixture di Jelajah" });
      await expect(toggle).toBeEnabled();
      await expect(toggle).not.toBeChecked();
      const target = await toggle.boundingBox();
      expect(target?.width).toBeGreaterThanOrEqual(44);
      expect(target?.height).toBeGreaterThanOrEqual(44);
      await toggle.tap();
      await expect(toggle).toBeChecked();
      await expect(bad.getByRole("button", { name: "Buka Jelajah" })).toBeVisible();
      await expect.poll(async () => {
        const cookies = await page.context().cookies();
        const cookie = cookies.find(({ name }) => name === "yomirra-disabled-sources");
        const disabledSources: unknown = cookie ? JSON.parse(decodeURIComponent(cookie.value)) : null;
        return Array.isArray(disabledSources) && !disabledSources.includes("komiku");
      }).toBe(true);
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("splash-screen")).toHaveCount(0, { timeout: 10_000 });
      await expect(toggle).toBeChecked();
      await toggle.tap();
      await expect(toggle).not.toBeChecked();
      await expect(bad.getByRole("button", { name: "Buka Jelajah" })).toHaveCount(0);
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("splash-screen")).toHaveCount(0, { timeout: 10_000 });
      await expect(toggle).toBeEnabled();
      await expect(toggle).not.toBeChecked();
    }
  });
}
