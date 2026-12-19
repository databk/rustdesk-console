include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-rustdesk-console
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=AGPL-3.0-only

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-rustdesk-console
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI support for RustDesk Console
  DEPENDS:=+luci-base +rustdesk-console
  PKGARCH:=all
endef

define Build/Compile
	for lang in $$(ls ./po 2>/dev/null | grep -v templates); do \
		mkdir -p $(PKG_BUILD_DIR)/po/$$lang; \
		$(STAGING_DIR_HOST)/bin/msgfmt -o $(PKG_BUILD_DIR)/po/$$lang/$(PKG_NAME).lmo ./po/$$lang/$(PKG_NAME).po; \
	done
endef

define Package/luci-app-rustdesk-console/install
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-rustdesk-console.json $(1)/usr/share/luci/menu.d/
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-rustdesk-console.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view
	$(INSTALL_DATA) ./rustdesk-console.js $(1)/www/luci-static/resources/view/
	for lang in $$(ls ./po 2>/dev/null | grep -v templates); do \
		$(INSTALL_DIR) $(1)/usr/share/luci/i18n; \
		$(INSTALL_DATA) $(PKG_BUILD_DIR)/po/$$lang/$(PKG_NAME).lmo $(1)/usr/share/luci/i18n/$(PKG_NAME).$$lang.lmo; \
	done
endef

$(eval $(call BuildPackage,luci-app-rustdesk-console))
