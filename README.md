# SEP'ESP — Smart Espresso & Brewing Controller

CERA+ PCM03S Max(`Hi-t-1292G0`) 에스프레소 머신과 Timemore Dot(`TES017`) 저울을 Web Bluetooth로 연동·제어하는 웹 앱입니다.

## 파일 구조 (Cursor AI · GitHub 관리용 모듈 분리)
- `index.html`: 공통 헤더, 상단 탭(`에스프레소` / `브루잉`), 기기 연결 카드, 통합 기록·설정 모달
- `timemore-dot.js`: Timemore Dot(`0xFFF0`/`0xFFF1`/`0xFFF2`) 공통 BLE 드라이버 (에스프레소·브루잉 탭 전환 시에도 연결 유지)
- `espresso.js`: CERA+ PCM03S Max(`7F`/`7E` 프로토콜) 제어, 커스텀 프리셋, 자동정지, 에스프레소 샷 기록
- `brewing.js`: Timemore Dot 브루잉 모드(일반 수동 / 첫 물줄기 자동 타이머 / 가이드 푸어오버), 브루잉 전용 기록

## GitHub Pages 배포 방법
1. 이 폴더의 파일 4개(`index.html`, `timemore-dot.js`, `espresso.js`, `brewing.js`)와 `README.md`를 GitHub 저장소에 업로드합니다.
2. 저장소 **Settings → Pages**에서 `Deploy from a branch` (`main` / `/ (root)`)를 선택하면 `https://<아이디>.github.io/<저장소>/` 주소로 바로 사용할 수 있습니다. (Web Bluetooth는 `https://` 환경에서 동작합니다.)

© 2026 SEP'ESP (Joseph. Y.). All Rights Reserved.
