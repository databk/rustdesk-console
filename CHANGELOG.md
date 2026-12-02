# [1.13.0](https://github.com/databk/rustdesk-console/compare/1.12.1...1.13.0) (2026-12-02)


### Bug Fixes

* **ci:** harden Docker sqlite3 installation and raise migration test timeout ([#567](https://github.com/databk/rustdesk-console/issues/567)) ([b5d63a6](https://github.com/databk/rustdesk-console/commit/b5d63a6fe467de4f9d7aa13d4406d71198468c40))
* **sea:** pass --macho-segment-name NODE_SEA to postject on macOS ([#571](https://github.com/databk/rustdesk-console/issues/571)) ([352b747](https://github.com/databk/rustdesk-console/commit/352b7472bfa9533b7bddf1bb340fce3f8e87602a))
* **updater:** native SQLite backups, MySQL/recovery hardening, and release manifest fixes ([#565](https://github.com/databk/rustdesk-console/issues/565)) ([0f50086](https://github.com/databk/rustdesk-console/commit/0f50086287ac18e1aaaf5a69e4be39aa295c522d))


### Features

* **updater:** add Docker Engine HTTP client, registry verifier, and container config preservation ([#568](https://github.com/databk/rustdesk-console/issues/568)) ([8764946](https://github.com/databk/rustdesk-console/commit/87649469e95cc87a2ce8c4b068858511244b4302))
* **updater:** default socketless 2-container layout with opt-in Docker Engine updater profile ([#569](https://github.com/databk/rustdesk-console/issues/569)) ([c815ee1](https://github.com/databk/rustdesk-console/commit/c815ee1da59d24b0a73e4f25c95ae1f87e55a53b))



## [1.12.1](https://github.com/databk/rustdesk-console/compare/1.12.0...1.12.1) (2026-11-30)


### Bug Fixes

* **ci:** add docker job to finalize dependencies ([#549](https://github.com/databk/rustdesk-console/issues/549)) ([a9ea70e](https://github.com/databk/rustdesk-console/commit/a9ea70e800ae4757c13e5738ef819e0a18ca6222))
* **ci:** expose clean_changelog output from changelog job ([#536](https://github.com/databk/rustdesk-console/issues/536)) ([d6bccc4](https://github.com/databk/rustdesk-console/commit/d6bccc49a1b35eb7a1789715fea4308eee5a0696))
* **devices:** store canonical UUIDs instead of base64 ([#548](https://github.com/databk/rustdesk-console/issues/548)) ([1f164f2](https://github.com/databk/rustdesk-console/commit/1f164f21057d115be35305a127e65d8c61af3c9d)), closes [#534](https://github.com/databk/rustdesk-console/issues/534)
* **sea:** preserve Linux ELF dynamic tables and verify injected executables ([#563](https://github.com/databk/rustdesk-console/issues/563)) ([049f342](https://github.com/databk/rustdesk-console/commit/049f342e5a956db7683e01436fe046e7ebfbcb17))
* **updater:** verify live Compose services instead of config hash ([#546](https://github.com/databk/rustdesk-console/issues/546)) ([d6d868f](https://github.com/databk/rustdesk-console/commit/d6d868fdaeda053e1f5b788431894ea86ae8b862)), closes [#481](https://github.com/databk/rustdesk-console/issues/481)



# [1.12.0](https://github.com/databk/rustdesk-console/compare/1.11.0...1.12.0) (2026-11-22)


### Bug Fixes

* add --provenance=false to imagetools create for ACR ([#508](https://github.com/databk/rustdesk-console/issues/508)) ([cb2e6f3](https://github.com/databk/rustdesk-console/commit/cb2e6f38a16bc74be62ee761fbd95de8106ec5f8))
* **database:** run SQLite transactions and writes one at a time ([#510](https://github.com/databk/rustdesk-console/issues/510)) ([48112ac](https://github.com/databk/rustdesk-console/commit/48112ac9da703d7ccb67161ab855cf31833df1e2))
* **db:** validate every MySQL repair statement as additive ([#514](https://github.com/databk/rustdesk-console/issues/514)) ([4a7a48b](https://github.com/databk/rustdesk-console/commit/4a7a48b41b24be120ebf8670ca9b54be2237ef57))
* disable provenance for ACR compatibility ([#506](https://github.com/databk/rustdesk-console/issues/506)) ([be3b732](https://github.com/databk/rustdesk-console/commit/be3b73282e44a88d7f53bd2f0486032e71ac4ed1))
* replace imagetools with second build for ACR push ([#509](https://github.com/databk/rustdesk-console/issues/509)) ([2d343d6](https://github.com/databk/rustdesk-console/commit/2d343d65b3b5e40558c22a3f9a3544b344c0a51f))
* **settings:** reuse the saved SMTP password when testing a saved configuration ([#527](https://github.com/databk/rustdesk-console/issues/527)) ([0fbea4d](https://github.com/databk/rustdesk-console/commit/0fbea4dc7cf69003d9eda513c511f6cc146450f7))
* unify build token naming across frontend and backend ([#513](https://github.com/databk/rustdesk-console/issues/513)) ([0b8018f](https://github.com/databk/rustdesk-console/commit/0b8018fe97c6461aa4059eb0834cfbf2372249eb))
* **updater:** log which registration requirement is not met ([#524](https://github.com/databk/rustdesk-console/issues/524)) ([03303d9](https://github.com/databk/rustdesk-console/commit/03303d9b82b29a0f85efb96fbc1043545fa95923)), closes [#481](https://github.com/databk/rustdesk-console/issues/481) [#481](https://github.com/databk/rustdesk-console/issues/481)


### Features

* add ACR Docker image push to CI workflows ([#504](https://github.com/databk/rustdesk-console/issues/504)) ([00ca532](https://github.com/databk/rustdesk-console/commit/00ca5321b8c2b579f3dc36e23ef977d86cb4aebe))
* add background build status sync service ([#532](https://github.com/databk/rustdesk-console/issues/532)) ([684ebce](https://github.com/databk/rustdesk-console/commit/684ebce78875726ac0fb40ccd05c9f4ce6eb90f3))
* **audit:** correlate console audit records with a per-request ID ([#503](https://github.com/databk/rustdesk-console/issues/503)) ([07d05e5](https://github.com/databk/rustdesk-console/commit/07d05e509642ff1bcadfec795d6257ed049c68de)), closes [#364](https://github.com/databk/rustdesk-console/issues/364)
* **audit:** record client IP and user agent on console audit records ([#528](https://github.com/databk/rustdesk-console/issues/528)) ([6c381cb](https://github.com/databk/rustdesk-console/commit/6c381cb8995bfa0b36fcb315f4ddfcbb84cb4139))
* **custom-client:** align build status with GitHub Actions conclusion ([#525](https://github.com/databk/rustdesk-console/issues/525)) ([7511509](https://github.com/databk/rustdesk-console/commit/75115092e02e85733d9da0d7e9a70a89ee7d5484))
* **custom-client:** replace Nexus with GitHub Actions-based custom client builder ([#473](https://github.com/databk/rustdesk-console/issues/473)) ([c396340](https://github.com/databk/rustdesk-console/commit/c39634088aab07aaebc0201fb14812ca0cf8eea4)), closes [PKCS#8](https://github.com/PKCS/issues/8) [#490](https://github.com/databk/rustdesk-console/issues/490)
* **db:** support MariaDB 10.6+ with its own TypeORM dialect ([#512](https://github.com/databk/rustdesk-console/issues/512)) ([5f05b70](https://github.com/databk/rustdesk-console/commit/5f05b70589d911f6c5bf9f0fafad79f3e7517849)), closes [#507](https://github.com/databk/rustdesk-console/issues/507) [#507](https://github.com/databk/rustdesk-console/issues/507) [#511](https://github.com/databk/rustdesk-console/issues/511)
* **devices:** add server-side sorting to device lists ([#501](https://github.com/databk/rustdesk-console/issues/501)) ([b885bfc](https://github.com/databk/rustdesk-console/commit/b885bfc0210f23cb774d546a121227d9f1e7c17e))
* **devices:** merge hbbs peer presence into device inventory ([#500](https://github.com/databk/rustdesk-console/issues/500)) ([c5ae56a](https://github.com/databk/rustdesk-console/commit/c5ae56aee74c63c885091db4febd98e69ef75562))
* **logging:** add LOG_LEVEL environment variable ([#499](https://github.com/databk/rustdesk-console/issues/499)) ([a8368c3](https://github.com/databk/rustdesk-console/commit/a8368c3a4efdfadea5bc2bad7d9d287cb411237d)), closes [#494](https://github.com/databk/rustdesk-console/issues/494)
* **logging:** configurable log level, DB logging, request logging and audit coverage ([#533](https://github.com/databk/rustdesk-console/issues/533)) ([55ac780](https://github.com/databk/rustdesk-console/commit/55ac780fe1dc917baeccba13e9a7f8d9636c8197))
* **openwrt:** add native APK packages with procd and LuCI ([#496](https://github.com/databk/rustdesk-console/issues/496)) ([c28415f](https://github.com/databk/rustdesk-console/commit/c28415fbd3465312e38d081b62c01d4eb6caabc4))



# [1.11.0](https://github.com/databk/rustdesk-console/compare/1.10.0...1.11.0) (2026-11-08)


### Bug Fixes

* **compose:** persist native server data and connect the relay control channel ([#460](https://github.com/databk/rustdesk-console/issues/460)) ([c18c93f](https://github.com/databk/rustdesk-console/commit/c18c93f6e2ba6a2a72f078d10a5162f9cbc5d5c6))
* **devices:** add opt-in isolation for cloned client UUIDs ([#464](https://github.com/databk/rustdesk-console/issues/464)) ([9a7cebe](https://github.com/databk/rustdesk-console/commit/9a7cebed4f99e09e9a0b3599244f6e866a9de465))
* **oidc:** accept apiDomain sent by recent RustDesk clients ([#483](https://github.com/databk/rustdesk-console/issues/483)) ([80fa383](https://github.com/databk/rustdesk-console/commit/80fa383a20c6571bcd7929d121aa66cad14d2270))
* **server-management:** show a relay that reuses the primary node id ([#469](https://github.com/databk/rustdesk-console/issues/469)) ([e277c54](https://github.com/databk/rustdesk-console/commit/e277c54cde15aa17f3d2faac9a0d48f02f299bc2))


### Features

* **audit:** record canonical actions for console audit ([#490](https://github.com/databk/rustdesk-console/issues/490)) ([47c5092](https://github.com/databk/rustdesk-console/commit/47c5092194e632777167c8580ad0f9de6bc04541))
* **settings:** manage device clone isolation via general settings UI/API ([#471](https://github.com/databk/rustdesk-console/issues/471)) ([bde2a7d](https://github.com/databk/rustdesk-console/commit/bde2a7d009ca1bf267bf6d4c4d70da1055ff0373))



# [1.10.0](https://github.com/databk/rustdesk-console/compare/1.9.1...1.10.0) (2026-10-18)


### Bug Fixes

* **ci:** install git in Alpine container for musl SEA build ([#419](https://github.com/databk/rustdesk-console/issues/419)) ([c3c5bf0](https://github.com/databk/rustdesk-console/commit/c3c5bf046dafb7a8142a7e0b6d023b61d157185b))
* **ci:** pass SOURCE_COMMIT to Alpine container to avoid git call ([#420](https://github.com/databk/rustdesk-console/issues/420)) ([c55f0aa](https://github.com/databk/rustdesk-console/commit/c55f0aa125a44ad761ef04bf5704e2232648b512))
* **ci:** use App token for release push by disabling checkout credential persistence ([#400](https://github.com/databk/rustdesk-console/issues/400)) ([2fc563e](https://github.com/databk/rustdesk-console/commit/2fc563edbbaacae5426a23dd412d27403deab89e))
* **db:** repair stray legacy unique constraints when baselining ([#441](https://github.com/databk/rustdesk-console/issues/441)) ([884dafb](https://github.com/databk/rustdesk-console/commit/884dafb1b3a98b2c31a7389ed9705b0633fe6730)), closes [#432](https://github.com/databk/rustdesk-console/issues/432)
* **legacy-ab:** align legacy address book peer lookup with new API behavior ([#423](https://github.com/databk/rustdesk-console/issues/423)) ([0f7673a](https://github.com/databk/rustdesk-console/commit/0f7673a82a937173c797af693aa279a8c98ddde8))
* **rbac:** replace dashboard super-admin-only access with dashboard.view permission ([#424](https://github.com/databk/rustdesk-console/issues/424)) ([630cdba](https://github.com/databk/rustdesk-console/commit/630cdba399608b93a8ae6667f78bff995fd2b23c)), closes [#415](https://github.com/databk/rustdesk-console/issues/415)


### Features

* add coordinated system updates for managed Docker and Linux installations ([#394](https://github.com/databk/rustdesk-console/issues/394)) ([abec7c0](https://github.com/databk/rustdesk-console/commit/abec7c05fd4c1ee5c0bf834fce7531967f36f51b))
* **auth:** add self-service password reset via email links ([#444](https://github.com/databk/rustdesk-console/issues/444)) ([3ee986f](https://github.com/databk/rustdesk-console/commit/3ee986f8a8471fc74171080837386256fa872e07))
* **compose:** replace the integrated template with a server profile ([#443](https://github.com/databk/rustdesk-console/issues/443)) ([030119c](https://github.com/databk/rustdesk-console/commit/030119c0d9d7685c0070ce0fc3b85ccb14b6d2df))
* **db:** replace production schema sync with migrations ([#399](https://github.com/databk/rustdesk-console/issues/399)) ([80f5710](https://github.com/databk/rustdesk-console/commit/80f57106c8e31d467110cf312bf74d88cd37c1c5))
* **devices:** enforce disable at the hbbs admission layer ([#450](https://github.com/databk/rustdesk-console/issues/450)) ([b8062dd](https://github.com/databk/rustdesk-console/commit/b8062dd830d8f082086eaa6d598917426fdf15b2))
* **devices:** keep deleted devices deleted with tombstones ([#451](https://github.com/databk/rustdesk-console/issues/451)) ([7e383ae](https://github.com/databk/rustdesk-console/commit/7e383ae022f8b6d989a6fed3766e51b5e7bd3fbb))
* **devices:** release the device id at hbbs when deleting a device ([#452](https://github.com/databk/rustdesk-console/issues/452)) ([2c61dec](https://github.com/databk/rustdesk-console/commit/2c61decb698e42e1130450abc52eefec124863cf)), closes [databk/rustdesk-server#66](https://github.com/databk/rustdesk-server/issues/66)
* integrate hbbs and hbbr management with node agents ([#396](https://github.com/databk/rustdesk-console/issues/396)) ([dc2100f](https://github.com/databk/rustdesk-console/commit/dc2100f29edd57f6ccff7b5f05b5f01d8b32ffcc))
* **oidc:** sync user avatars from the OIDC provider picture claim ([#446](https://github.com/databk/rustdesk-console/issues/446)) ([ec94658](https://github.com/databk/rustdesk-console/commit/ec946585de4cad47951b6769a241ed71905ff1c1))
* **server-management:** talk to the hbbs management API directly ([#439](https://github.com/databk/rustdesk-console/issues/439)) ([44dc9da](https://github.com/databk/rustdesk-console/commit/44dc9da98b9a4007930f0942a13486b6e5325193))
* **settings:** manage web client and server management config in the database ([#447](https://github.com/databk/rustdesk-console/issues/447)) ([4e51792](https://github.com/databk/rustdesk-console/commit/4e51792e17d609a653c3b5da83a4025b480048e9))
* **web-client:** authorize browser sessions and add TCP diagnostics ([#393](https://github.com/databk/rustdesk-console/issues/393)) ([a73f005](https://github.com/databk/rustdesk-console/commit/a73f005e8a288f4a3bb894475eb3ab60356fa9b4))


### Performance Improvements

* **auth:** deduplicate authorization queries per request ([#445](https://github.com/databk/rustdesk-console/issues/445)) ([78fe9fd](https://github.com/databk/rustdesk-console/commit/78fe9fddd4a3d9602f24eb91f7098da3a3fe1b3a))
* **heartbeat:** buffer writes in memory and flush periodically ([#398](https://github.com/databk/rustdesk-console/issues/398)) ([1c823fc](https://github.com/databk/rustdesk-console/commit/1c823fce5e688fe02c59aece0001ddd1fc10eebd))
* **heartbeat:** cache strategy resolution, eliminate redundant peer query, and harden shutdown flush ([#418](https://github.com/databk/rustdesk-console/issues/418)) ([1358287](https://github.com/databk/rustdesk-console/commit/1358287d95ff874be0f03bb9f43bda6c87196848))



