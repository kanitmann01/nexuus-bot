"""Zip package/ into nexuus-mail-flow.zip and check it matches the legacy package layout."""
import json, pathlib, zipfile
root = pathlib.Path(__file__).parent
pkg = root / "package"
out = root / "nexuus-mail-flow.zip"
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for p in sorted(pkg.rglob("*.json")):
        json.loads(p.read_text())  # must parse
        z.write(p, p.relative_to(pkg).as_posix())  # forward slashes, no package/ prefix
with zipfile.ZipFile(out) as z:
    names = set(z.namelist())
    m = json.loads(z.read("manifest.json"))
    inner = json.loads(z.read("Microsoft.Flow/flows/manifest.json"))
    (fid,) = inner["flowAssets"]["assetPaths"]
    d = f"Microsoft.Flow/flows/{fid}/"
    assert {"manifest.json", "Microsoft.Flow/flows/manifest.json", d + "definition.json", d + "apisMap.json", d + "connectionsMap.json"} == names, names
    res = m["resources"]
    flow = res[fid]; assert flow["type"] == "Microsoft.Flow/flows" and flow["hierarchy"] == "Root"
    apis, cons = json.loads(z.read(d + "apisMap.json")), json.loads(z.read(d + "connectionsMap.json"))
    assert apis.keys() == cons.keys()
    for k in apis:
        assert res[apis[k]]["name"] == k and res[cons[k]]["dependsOn"] == [apis[k]]
        assert {apis[k], cons[k]} <= set(flow["dependsOn"])
    props = json.loads(z.read(d + "definition.json"))["properties"]
    assert props["connectionReferences"].keys() == apis.keys()
    used = {a["inputs"]["host"]["connectionName"] for a in {**props["definition"]["triggers"], **props["definition"]["actions"]}.values()}
    assert used == set(apis), used
print("ok", out, sorted(names))
