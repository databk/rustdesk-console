include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-rustdesk-console
PKG_VERSION:=1.0.0
PKG_RELEASE:=1
PKG_LICENSE:=AGPL-3.0-only
PKG_BUILD_DEPENDS:=luci-base/host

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
	for lang in $$$$(ls ./po 2>/dev/null | grep -v templates); do \
		mkdir -p $(PKG_BUILD_DIR)/po/$$$$lang || exit 1; \
		po2lmo ./po/$$$$lang/$(PKG_NAME).po $(PKG_BUILD_DIR)/po/$$$$lang/$(PKG_NAME).lmo || exit 1; \
	done
endef

define Package/luci-app-rustdesk-console/install
	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-rustdesk-console.json $(1)/usr/share/luci/menu.d/
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-rustdesk-console.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view
	$(INSTALL_DATA) ./rustdesk-console.js $(1)/www/luci-static/resources/view/
	for lang in $$$$(ls ./po 2>/dev/null | grep -v templates); do \
		suffix=$$$$lang; \
		case $$$$lang in \
			zh_Hans) suffix=zh-cn ;; \
			pt_BR) suffix=pt-br ;; \
		esac; \
		$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n || exit 1; \
		$(INSTALL_DATA) $(PKG_BUILD_DIR)/po/$$$$lang/$(PKG_NAME).lmo $(1)/usr/lib/lua/luci/i18n/$(PKG_NAME).$$$$suffix.lmo || exit 1; \
	done
endef

$(eval $(call BuildPackage,luci-app-rustdesk-console))
