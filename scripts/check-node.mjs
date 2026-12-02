// Plain JS on purpose: must run (and explain) even on Node versions that cannot execute .ts files.
const [major, minor] = process.versions.node.split(".").map(Number);
const ok = major > 22 || (major === 22 && minor >= 18);
if (!ok) {
  console.error("");
  console.error(`  [오류] Node.js ${process.versions.node} 버전은 지원하지 않습니다.`);
  console.error("  https://nodejs.org 에서 Node.js 22.18 이상 LTS 버전을 설치한 뒤 다시 실행하세요.");
  console.error("");
  process.exit(1);
}
