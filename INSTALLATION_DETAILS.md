# 📦 คู่มือและรายละเอียดการติดตั้ง `agy-memory-layer` (Installation Lifecycle)

เอกสารฉบับนี้อธิบายอย่างละเอียดว่า เมื่อรันสคริปต์ `./plugins/agy-memory-layer/scripts/install.sh` ระบบจะไปทำอะไร ที่ไหน อย่างไรบ้าง ทั้งในเครื่องของคุณและในระบบของ Antigravity CLI

---

## 🗺️ แผนผังโฟลเดอร์และ Path ทั้งหมดที่เกี่ยวข้อง

```text
[เครื่องของคุณ / Host Machine]
│
├── 1. Source Repository (ที่ตั้งโปรเจกต์นี้)
│   └── plugins/agy-memory-layer/
│       ├── plugin.json
│       ├── hooks.json
│       ├── mcp_config.json          [ลงทะเบียน Bundled Stdio MCP Server "agy-memory"]
│       ├── agents/                  [Declarative Subagent Role Manifests (9 Roles)]
│       ├── prompts/                 [Prompt Warehouse (system, persona, subagents)]
│       ├── rules/AGENTS.md
│       ├── skills/*/SKILL.md        [20 Workflow Skills]
│       └── scripts/*.ts / *.sh
│
├── 2. Antigravity Plugins Directory (ระดับ Global)
│   └── ~/.gemini/antigravity-cli/plugins/
│       └── agy-memory-layer  ─────────────► [Symlink ชี้กลับมาที่ Source Repo]
│
└── 3. Memory Git Storage Directory (ที่เก็บข้อมูล Memory - Tiered v2)
    └── ~/.gemini/memory/                    [Git Repository แยกอิสระ]
        ├── .git/                            [Commit History & Snapshots]
        ├── Core.md                          [แกนความจำหลัก Always-Loaded (Tiered v2)]
        ├── index.md                         [สารบัญระดับบนสุดชี้ไปยังไฟล์ลูก]
        ├── system/                          [Memory ที่ active ทุกครั้ง + system/index.md]
        │   ├── index.md
        │   ├── persona.md                   [Agent Persona]
        │   └── human/
        │       ├── index.md
        │       ├── identity.md              [ตัวตนและบริบทการทำงานร่วมกัน]
        │       └── prefs/*.md               [Preference แยกตามหัวข้อ]
        ├── reference/                       [หลักฐานสำหรับค้นเมื่อจำเป็น + reference/index.md]
        ├── procedures/                      [ขั้นตอนการทำงานแบบ deferred + procedures/index.md]
        ├── projects/
        │   └── <project-slug>/              [แยกตามชื่อแต่ละโปรเจกต์]
        │       ├── index.md
        │       ├── system/*.md              [Inject เฉพาะตอนอยู่โปรเจกต์นี้]
        │       └── reference/*.md           [รายละเอียดสำหรับค้นเมื่อจำเป็น]
        └── archives/                        [ประวัติและหลักฐานเดิม ไม่ inject]
```

State ชั่วคราวของ proposal, Dream cursor และไฟล์ HTML ของ offline Memory Palace จะอยู่ที่ `~/.gemini/memory.state/` (เช่น `~/.gemini/memory.state/viewers/palace-<slug>.html` สิทธิ์ `0600`) แยกจาก Git repository จึงไม่ถูก inject เข้า prompt และไม่ติดไปกับ memory commit
---

## ⚡ วิธีการติดตั้ง (Installation Methods)

### 1. แบบ One-Liner (คำสั่งเดียว ไม่ต้อง Clone - แนะนำ)
รันคำสั่งนี้ใน Terminal เครื่องใดก็ได้:
```bash
curl -fsSL https://raw.githubusercontent.com/mahirocoko/agy-memory-layer/main/install.sh | bash
```

### 2. แบบ Clone Source Code
```bash
git clone https://github.com/mahirocoko/agy-memory-layer.git
cd agy-memory-layer
./install.sh
```

---

## 🔍 ขั้นตอนการทำงานของ `install.sh` อย่างละเอียด (Step-by-Step)

### Step 1: ปรับสิทธิ์การรันไฟล์ Script (Permissions)
- **คำสั่ง**: `chmod +x plugins/agy-memory-layer/scripts/*.sh`
- **สิ่งที่เกิดขึ้น**: ให้สิทธิ์ execute กับสคริปต์ทั้งหมดในโฟลเดอร์ `scripts/` เพื่อให้ Antigravity CLI สามารถเรียกใช้งาน Hook และ Palace Generator ได้

### Step 2: สร้างและตั้งค่า Git Memory Repository (`~/.gemini/memory/`)
- **โฟลเดอร์เป้าหมาย**: `~/.gemini/memory/` (หรือ `$HOME/.gemini/memory/`)
- **สิ่งที่เกิดขึ้น**:
  1. สร้างโครง `system/`, `reference/`, `projects/` และ `archives/`
  2. ตรวจสอบว่ามี `.git/` อยู่หรือไม่ ถ้ายังไม่มีจะสั่ง:
     ```bash
     git init -b main
     ```
  3. สร้างไฟล์เริ่มต้นแบบแยก owner ชัดเจน:
     - `system/human/identity.md` : ตัวตนและบริบทการทำงานร่วมกัน
     - `system/human/prefs/communication.md` : ภาษาและสไตล์การสื่อสาร
     - `system/human/prefs/coding.md` : ค่า default ด้านโค้ด ใช้เมื่อ repo ไม่ได้กำหนดไว้
     - `system/persona.md` : บทบาท Stateful Pair Programmer
  4. ทำการ Commit ครั้งแรก:
     ```bash
     git add system/human/identity.md system/human/prefs/*.md system/persona.md
     git commit -m "memory-layer: initial memory repository bootstrap"
     ```

ถ้ามี MemFS เดิมอยู่แล้ว installer จะไม่ย้ายหรือเขียนทับไฟล์เก่าเอง โครง
`global/human.md`, `global/persona.md`, `project.md` และ `rules.md` ยังทำงานเป็น
legacy fallback ต่อได้ การย้ายไป layered memory ต้องผ่านแผน migration ที่มี
receipt ครบและได้รับอนุมัติก่อนเท่านั้น

### Step 3: ทำการเชื่อมโยง Plugin เข้ากับ Antigravity CLI และ ACP Profiles (Symlink)
- **โฟลเดอร์เป้าหมาย**: `~/.gemini/antigravity-cli/plugins/` และ `~/.t3/userdata/providers/antigravity/*/config/plugins/` (รวมถึง `~/.gemini/config/plugins/` หรือ `$GEMINI_HOME/config/plugins/` เมื่ออยู่ภายใน `$HOME`)
- **สิ่งที่เกิดขึ้น**:
  1. สร้างโฟลเดอร์ `~/.gemini/antigravity-cli/plugins/` และโฟลเดอร์ `config/plugins/` ของแต่ละ Antigravity ACP profile ที่เป็นโฟลเดอร์จริง (ข้าม symlink profile และข้าม path นอก `$HOME` เสมอ)
  2. ลบเฉพาะ symlink เก่าที่ปลายทางมี manifest ยืนยันว่าเป็น `agy-memory-layer` ถ้าเป็น path หรือ symlink ของระบบอื่น script จะหยุดทันที
  3. สร้าง Symbolic Link จาก Source โฟลเดอร์ไปยังระบบของ Antigravity CLI และ ACP profiles:
     ```bash
     ln -sf "/path/to/plugins/agy-memory-layer" "~/.gemini/antigravity-cli/plugins/agy-memory-layer"
     ```
  *ผลลัพธ์: ทำให้ทั้ง Antigravity CLI และ Antigravity ACP profile ค้นพบ Plugin นี้โดยอัตโนมัติ ไม่ว่าจะเปิดทำงานในโฟลเดอร์ไหน*

### Step 4: ทดสอบความถูกต้องของ Hook Scripts (Sanity Check)
- **สิ่งที่เกิดขึ้น**:
  1. ทดลองยิง Mock JSON เข้า `hook-inject-memory.sh` เพื่อเช็คว่า script ส่ง JSON ถูก schema และอ่าน memory จาก committed `HEAD` ได้
  2. ทดลองยิง Mock JSON เข้า `hook-memory-status.sh` เพื่อเช็คว่า Stop ส่ง `{"decision":"stop"}` โดยไม่แก้ไฟล์ ไม่ stage และไม่ commit

---

## ⚡ วงจรการทำงานเมื่อ Agent ทำงานจริง (Runtime Lifecycle)

เมื่อติดตั้งเสร็จแล้ว ในทุกๆ ครั้งที่คุณใช้งาน Antigravity CLI:

```mermaid
sequenceDiagram
    autonumber
    participant User as 👤 User
    participant Engine as 🤖 Antigravity CLI
    participant Hook as 🪝 PreInvocation Hook
    participant Mem as 📁 ~/.gemini/memory
    participant Stop as 🪝 Stop Hook

    User->>Engine: พิมพ์คำสั่ง / ข้อความ
    Engine->>Hook: เรียก hook-inject-memory.sh
    Hook->>Mem: compile global/current-project system จาก committed HEAD
    Hook-->>Engine: Inject system body + reference index แบบจำกัดขนาด
    Engine->>User: ประมวลผลและตอบกลับพร้อมบริบท
    Engine->>Stop: จบการทำงาน (Stop Event)
    Stop->>Mem: ตรวจสถานะ clean / dirty / conflict
    Stop-->>Engine: ส่ง decision=stop โดยไม่แก้ Git state
```

ถ้า repository มีไฟล์ที่ยังไม่ commit รอบถัดไปจะยังใช้เนื้อหาจาก `HEAD` เดิม
พร้อมแจ้งสถานะ dirty แยกต่างหาก ไฟล์ใหม่จะ active ก็ต่อเมื่อผ่าน writer ที่ตรวจ
path, base revision และ commit เฉพาะไฟล์ของงานนั้นแล้ว ส่วนการย้ายหรือลดทอน
ข้อมูลเดิมต้องใช้ curation ledger เพื่อเก็บที่มาไว้ครบ ไม่ลบเงียบ ๆ

---

## 🔄 รายละเอียดการอัปเดตเวอร์ชันใหม่ (`update.sh`)

หลังอัปเดต source checkout หรือรัน root installer เพื่อดึง remote cache แล้ว ใช้คำสั่งนี้เพื่อ refresh การติดตั้งที่ active อยู่:

```bash
# Refresh permissions, symlink และ hooks จาก source ปัจจุบัน
./plugins/agy-memory-layer/scripts/update.sh
```

`update.sh` **ไม่ได้สั่ง `git pull` และไม่ได้ดาวน์โหลด release ใหม่** หน้าที่ของมันมีแค่:

1. ตั้งสิทธิ์ execute ให้ scripts และ hooks
2. Refresh symlink ที่ Antigravity CLI ใช้อยู่
3. ตรวจ lifecycle hooks ทุกครั้ง และตรวจ plugin schema ด้วย `agy plugin validate` เมื่อเครื่องมี `agy` CLI
4. ไม่ stage, commit หรือลบไฟล์ใน `~/.gemini/memory/`

ถ้าเป็น local checkout ให้อัปเดต source ด้วย Git ก่อน ถ้าติดตั้งแบบ one-liner ให้รัน root installer ซ้ำเพื่ออัปเดต remote cache แล้วค่อยใช้ `/update`

---

เมื่อคุณต้องการลบหรือถอนการติดตั้ง:

### 1. แบบปกติ (Safe Uninstall - แนะนำ)
```bash
./plugins/agy-memory-layer/scripts/uninstall.sh
```
- **สิ่งที่ถูกลบ**: ลบ symlink ที่ยืนยัน ownership แล้วจากทั้ง `~/.gemini/antigravity-cli/plugins/agy-memory-layer`, `~/.gemini/config/plugins/agy-memory-layer`, และ `~/.t3/userdata/providers/antigravity/*/config/plugins/agy-memory-layer` (โดยไม่ตาม symlink profile)
- **สิ่งที่ยังอยู่**: ข้อมูล Memory ใน `~/.gemini/memory/` **จะยังอยู่ครบทั้งหมด** (หากลงใหม่ในอนาคต ความรู้เดิมจะไม่หาย)

### 2. แบบล้างหมดจด (Complete Purge)
```bash
./plugins/agy-memory-layer/scripts/uninstall.sh --purge --confirm-purge
```
- **สิ่งที่ถูกลบ**: ลบ symlink ของ Plugin ทั้งสองตำแหน่ง และลบโฟลเดอร์ `~/.gemini/memory/` ออกจากเครื่องทั้งหมด
- คำสั่งนี้ลบข้อมูลถาวร จึงต้องใส่ `--confirm-purge` ซ้ำอีกชั้น และ script จะไม่ purge ถ้า memory root เป็น symlink หรือไม่มีโครงสร้าง MemFS ที่ยืนยันได้ ส่วน symlink ของ plugin จะถูกลบก็ต่อเมื่อ manifest ปลายทางเป็น `agy-memory-layer` เท่านั้น ถ้าต้องการเก็บความจำ อย่าใช้ `--purge`

---

## 🛠️ วิธีตรวจสอบความเรียบร้อยด้วยตัวเอง

```bash
# 1. เช็คว่า Plugin ถูก Symlink ไปที่ Antigravity CLI แล้วหรือยัง
ls -la ~/.gemini/antigravity-cli/plugins/

# 2. เช็คว่า Git Memory Repository ทำงานปกติหรือไม่
git -C ~/.gemini/memory log --oneline

# 3. ทดสอบสร้างและเปิด Offline Memory Palace (`~/.gemini/memory.state/viewers/palace-<slug>.html`)
./plugins/agy-memory-layer/scripts/palace-server.sh --open
# (หากต้องการใช้ template แบบเดิม: ./plugins/agy-memory-layer/scripts/palace-server.sh --legacy --open)
```

---

## 🚀 วิธี Migrate สู่ Tiered v2 (`v1.25+`)

ระบบ Tiered v2 เพิ่ม `Core.md`, `index.md`, `<dir>/index.md`, `procedures/`, Bundled MCP Server (`"agy-memory"`) และ Offline Palace โดยไม่บังคับแก้ MemFS อัตโนมัติระหว่างอัปเดตปลั๊กอิน ผู้ใช้เดิมสามารถเลือกอัปเกรดแบบปลอดภัยตามสถานะ MemFS ของเครื่องได้ดังนี้:

- **กรณีที่ 1: ใช้ Layered MemFS อยู่แล้ว (`v1.15–v1.24`)** — การรัน `migrate-v2` จะเพิ่มเฉพาะ `Core.md`, `index.md` และ `<dir>/index.md` แบบ additive-only (`removals: []`) ไม่ลบหรือเขียนทับไฟล์ `system/` และ `reference/` เดิม
- **กรณีที่ 2: ใช้ Legacy 4 ไฟล์เดิม (ก่อน `v1.15`: `global/{human,persona}.md`, `projects/<slug>/{project,rules}.md`)** — `migrate-v2` จะสำรองต้นฉบับแบบ byte-for-byte ลง `archives/legacy-v1-<head12>/` แล้วย้ายเข้า `system/` และ `projects/<slug>/system/` พร้อม frontmatter และ index ทั้งหมดใน commit เดียว (หรือถ้าต้องการตรวจ disposition รายบรรทัดก่อน ให้รัน `layered-memory-migration.ts` ก่อนแล้วค่อยตามด้วย `migrate-v2`)
- **กรณีที่ 3: เริ่มโปรเจกต์/คลังความจำใหม่ใน Tiered v2** — ใช้ `memory-engine.ts init --dry-run` แล้วค่อยรัน `init`

### ขั้นตอนแนะนำทีละขั้น

```bash
# 1. รีเฟรชไฟล์ปลั๊กอิน, permission และ symlink ให้เป็นเวอร์ชันล่าสุด
./plugins/agy-memory-layer/scripts/update.sh

# 2. สำรอง MemFS และตรวจให้แน่ใจว่า working tree สะอาด (ห้ามมีไฟล์ค้างยังไม่ commit)
node --experimental-strip-types tools/memory-backup.ts export -o /tmp/memfs-backup.json
git -C ~/.gemini/memory status --short

# 3. ตรวจสถานะปัจจุบันและ Dry-Run แผน migration (ยังไม่เขียนไฟล์จริง)
node --experimental-strip-types plugins/agy-memory-layer/scripts/memory-engine.ts status
node --experimental-strip-types plugins/agy-memory-layer/scripts/memory-engine.ts migrate-v2 --dry-run

# 4. ถ้ารายการ writes/removals ถูกต้อง ให้สั่ง migrate จริง
node --experimental-strip-types plugins/agy-memory-layer/scripts/memory-engine.ts migrate-v2

# 5. ตรวจสอบโครงสร้าง, token budget (<= 32,000), และเปิด Offline Palace
node --experimental-strip-types plugins/agy-memory-layer/scripts/memory-engine.ts doctor
pnpm memory:health -- --workspace "$(pwd)"
./plugins/agy-memory-layer/scripts/palace-server.sh --open
```

หรือสั่งผ่าน MCP tool ของปลั๊กอิน (`"agy-memory"`) โดยตรง:
1. `agent_memory_manage({ "action": "migrate-v2", "dryRun": true })` เพื่อพรีวิวแผน
2. `agent_memory_manage({ "action": "migrate-v2" })` เพื่อรัน migration
3. `agent_memory_manage({ "action": "doctor" })` เพื่อตรวจสุขภาพหลังย้าย

### วิธีย้อนกลับ (Rollback) หากต้องการถอย

เนื่องจาก `migrate-v2` บันทึกทุกอย่างเป็น Git commit เดียวและเก็บต้นฉบับ Legacy ไว้ใน `archives/` จึงย้อนกลับแบบปลอดภัยได้ด้วย:

```bash
git -C ~/.gemini/memory log -n 5 --oneline
git -C ~/.gemini/memory revert --no-edit <migrate-v2-commit-sha>
```

หรือตรวจสอบและกู้คืนจากไฟล์ backup ด้วย `node --experimental-strip-types tools/memory-backup.ts import -i /tmp/memfs-backup.json --dry-run` ครับ
