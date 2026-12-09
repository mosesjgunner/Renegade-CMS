"""Check the V1-00 snapshot against the repository inputs. Run from repo root."""

from collections import Counter
import csv
import json
from pathlib import Path

ROOT = Path("docs/v1/evidence/V1-00")


def rows(path):
    with Path(path).open(newline="", encoding="utf-8") as file:
        return list(csv.DictReader(file))


rc4 = rows("docs/rc4/RC4-90-AREA-LEDGER.csv")
ux = rows("docs/v1/ux/UX-LEDGER.csv")
joined = rows(ROOT / "area-crosswalk.csv")
provider = rows("docs/rc4/PROVIDER-ACCEPTANCE.csv")
required_areas = Counter(str(i) for i in range(1, 91))
for source in (rc4, ux, joined):
    assert Counter(row["area"] for row in source) == required_areas

requirements = json.loads((ROOT / "requirements.json").read_text())
prompts = requirements["requirements"]
assert set(prompts) == {f"V1-{i:02d}" for i in range(40)}
for prompt in prompts.values():
    assert all(prompt[key] for key in ("source", "owner", "priority", "acceptance"))
    assert set(prompt["dependencies"]) <= set(prompts)

seen = set()
for key in requirements["dependency_order"]:
    assert key not in seen and set(prompts[key]["dependencies"]) <= seen
    seen.add(key)
assert seen == set(prompts)
assert Counter(x["id"] for x in requirements["inventory"]) == Counter(
    f"INV-{i:02d}" for i in range(1, 19)
)
assert len({entry["id"] for entry in requirements["lanes"]}) == 50
assert len(provider) == 26
old = {entry["area"]: entry for entry in rc4}
ux_status = {entry["area"]: entry["rc4_status"] for entry in ux}
for row in joined:
    before = old[row["area"]]
    assert row["primary_v1_owner"] in prompts
    assert row["historical_rc4_status"] == before["rc4_status"] == ux_status[row["area"]]
    assert row["original_subclaims"] == before["subclaims"]
    assert row["original_e3_acceptance"] == before["e3_requirement"]
scripts = json.loads(Path("package.json").read_text())["scripts"]
assert scripts == json.loads((ROOT / "script-inventory.json").read_text())
assert all(
    row["direct_path_exists"] == "yes" and Path(row["source_path"]).is_file()
    for row in rows(ROOT / "operator-anchors.csv")
)
print("PASS: 90 unique original areas, 40 V1 IDs, 50 producer lanes, 18 INV IDs,")
print("26 provider-register rows, original claims preserved, and no V1 dependency cycles.")
