#!/usr/bin/env python3
"""Gate runtime Maven components from a CycloneDX SBOM against OSV's public API.

Only public package names and versions are submitted. No repository source,
customer data, credential or configuration is sent. Fail closed on API errors.
This is advisory matching, not independent VAPT or a complete security audit.
"""
import json
import sys
import urllib.request

def main():
    path=sys.argv[1] if len(sys.argv)>1 else "target/bom.json"
    with open(path,encoding="utf-8") as f:
        bom=json.load(f)
    packages=sorted({(c["group"]+":"+c["name"],c["version"]) for c in bom.get("components",[])
                     if c.get("purl","").startswith("pkg:maven/") and c.get("group") and c.get("name") and c.get("version")})
    if not packages:
        raise RuntimeError("No Maven packages in SBOM")
    hits=[]
    for i in range(0,len(packages),100):
        batch=packages[i:i+100]
        payload={"queries":[{"package":{"ecosystem":"Maven","name":name},"version":version} for name,version in batch]}
        req=urllib.request.Request("https://api.osv.dev/v1/querybatch",data=json.dumps(payload).encode(),headers={"Content-Type":"application/json","User-Agent":"cib-nexus-sbom-check/1.0"})
        with urllib.request.urlopen(req,timeout=45) as response:
            result=json.load(response)
        results=result.get("results")
        if not isinstance(results,list) or len(results)!=len(batch):
            raise RuntimeError("Invalid OSV response")
        for (name,version),matches in zip(batch,results):
            if matches.get("next_page_token"):
                raise RuntimeError("OSV response pagination requires review")
            for v in matches.get("vulns",[]):
                hits.append({"package":name,"version":version,"advisory":v["id"]})
    print(json.dumps({"packages":len(packages),"advisories":hits},indent=2))
    return 1 if hits else 0

if __name__=="__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print("OSV scan unavailable or invalid: "+str(exc),file=sys.stderr)
        sys.exit(2)
