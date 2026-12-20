# [1.15.0](https://github.com/databk/rustdesk-console/compare/1.14.0...1.15.0) (2026-12-20)


### Bug Fixes

* **auth:** enforce TFA setup flow and prevent self-lockout ([#601](https://github.com/databk/rustdesk-console/issues/601)) ([b1ea740](https://github.com/databk/rustdesk-console/commit/b1ea7407ab0e62f9687e207b4feceaee3eb60703)), closes [#596](https://github.com/databk/rustdesk-console/issues/596) [#596](https://github.com/databk/rustdesk-console/issues/596)
* **ci:** update PKG_VERSION in luci-app Makefile for nightly builds ([#594](https://github.com/databk/rustdesk-console/issues/594)) ([96ecfaa](https://github.com/databk/rustdesk-console/commit/96ecfaa42a2eaaf0c46ea12b5453af9d6d8fca5e))
* **devices:** stop sysinfo retry storms for deleted devices ([#590](https://github.com/databk/rustdesk-console/issues/590)) ([#591](https://github.com/databk/rustdesk-console/issues/591)) ([004e70a](https://github.com/databk/rustdesk-console/commit/004e70a13c04b9b905137d0139af1f89755fc16d))
* **openwrt:** reset luci-app PKG_RELEASE to 1 ([#595](https://github.com/databk/rustdesk-console/issues/595)) ([897646c](https://github.com/databk/rustdesk-console/commit/897646c63da1029cc0c4894f2058adc5cedacc8e))


### Features

* **ci:** add OpenWrt APK build to nightly workflow ([#592](https://github.com/databk/rustdesk-console/issues/592)) ([7ce96c5](https://github.com/databk/rustdesk-console/commit/7ce96c5902f6718b69456a51397fbf58df3eb365))
* **custom-client:** add optional configName for custom download filename ([#600](https://github.com/databk/rustdesk-console/issues/600)) ([540df9c](https://github.com/databk/rustdesk-console/commit/540df9cc94d5d6247608176b31913ab0d3e7c3c1)), closes [#599](https://github.com/databk/rustdesk-console/issues/599)
* **luci:** add i18n support with zh_Hans translation ([#602](https://github.com/databk/rustdesk-console/issues/602)) ([7302f2f](https://github.com/databk/rustdesk-console/commit/7302f2faf56c59dccc6df2be5fac226d583b1dd7))
* **setup:** initialize the first administrator from the web UI ([#597](https://github.com/databk/rustdesk-console/issues/597)) ([4800c8a](https://github.com/databk/rustdesk-console/commit/4800c8a62b2e9b269f3a1443166e3f2adb818ab9))



# [1.14.0](https://github.com/databk/rustdesk-console/compare/1.13.0...1.14.0) (2026-12-09)


### Bug Fixes

* **auth:** unify 2FA methods with a user-defined order ([#574](https://github.com/databk/rustdesk-console/issues/574)) ([fd9bb5e](https://github.com/databk/rustdesk-console/commit/fd9bb5ee0a24e83ab8b64e2182c100252496d3df)), closes [#573](https://github.com/databk/rustdesk-console/issues/573)


### Features

* **web-client:** add device filtering, os_family, last_online sort, and peers.id index ([#587](https://github.com/databk/rustdesk-console/issues/587)) ([497ec4c](https://github.com/databk/rustdesk-console/commit/497ec4ca5048b50e7ddae0c407fcf242e405bedf))
* **web-client:** add web_client.view_camera RBAC permission and VIEW_CAMERA binding ([#588](https://github.com/databk/rustdesk-console/issues/588)) ([7a0dbdf](https://github.com/databk/rustdesk-console/commit/7a0dbdfba53da035d85c56282bbd002d34fc31ae))
* **web-client:** add WebRTC P2P signaling, ICE config, and revocation sync ([#585](https://github.com/databk/rustdesk-console/issues/585)) ([ebe257c](https://github.com/databk/rustdesk-console/commit/ebe257c50304d0cf314c5ccc41ba4f9d6b0a420e))
* **web-client:** simplify gateway settings and add connectivity probe ([#575](https://github.com/databk/rustdesk-console/issues/575)) ([92ac57c](https://github.com/databk/rustdesk-console/commit/92ac57c8164c442f25b0847a324c12b3949125e4))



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



