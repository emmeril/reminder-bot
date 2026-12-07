function createDashboardState() {
  return {
        loading: {
          status: false,
          activeHotspotUsers: false,
          backups: false,
          hotspotOptions: false,
          voucherOptions: false,
          voucherHistory: false,
          voucherStats: false,
          voucherRevenue: false,
          voucherProfile: false,
          voucherGeneration: false,
          broadcast: false,
          scheduler: false,
          templates: false,
        },
        toast: {
          show: false,
          message: "",
          timer: null,
          duration: 10000,
          remaining: 0,
          startedAt: 0,
          paused: false,
        },
        processingModal: {
          open: false,
          message: "Memproses data...",
          startedAt: 0,
          minVisibleMs: 350,
          activeCount: 0,
        },
        toastQueue: [],
        deleteConfirm: {
          open: false,
          loading: false,
          title: "",
          description: "",
          confirmLabel: "Hapus",
          processingMessage: "Memproses tindakan...",
          action: null,
          returnFocusElement: null,
        },
        formErrors: {
          manual: "",
          broadcast: "",
          recipients: "",
          contact: "",
          contactEdit: "",
          hotspotAccount: "",
          hotspotAccessMode: "",
          hotspotSchedule: "",
          voucher: "",
          voucherProfile: "",
          accountDelivery: "",
          template: "",
          settings: "",
          appIcon: "",
          deleteConfirm: "",
        },
        contactEditModal: {
          open: false,
          loading: false,
        },
        contactCreateModal: {
          open: false,
          loading: false,
        },
        hotspotAccountModal: {
          open: false,
          loading: false,
          editingContactId: "",
        },
        hotspotScheduleModal: {
          open: false,
          loading: false,
          contact: null,
        },
        hotspotAccessModeModal: {
          open: false,
          loading: false,
          contact: null,
          mode: "HOTSPOT_ONLY",
          returnFocusId: "",
        },
        billingActionModal: {
          open: false,
          contact: null,
          activeTab: "actions",
          paymentMethod: "",
          amountDraft: "",
          amountSaving: false,
          amountError: "",
          returnFocusId: "",
        },
        accountDeliveryModal: {
          open: false,
          loading: false,
          contact: null,
          includePortal: true,
          includeHotspot: false,
        },
        templateModal: {
          open: false,
          loading: false,
          mode: "create",
          originalName: "",
          returnFocusId: "",
        },
        voucherCreateModal: {
          open: false,
          returnFocusId: "voucher-create-button",
        },
        voucherProfileModal: {
          open: false,
          returnFocusId: "voucher-profile-button",
        },
        branding: {
          hasIcon: false,
          version: "",
          pendingDataUrl: "",
          removePending: false,
          dirty: false,
          processing: false,
        },
        activeMenu: "overview",
        activeContactTab: "data",
        activeSettingsTab: "general",
        activeVoucherTab: "create",
        activeRevenueTab: "customers",
        sidebarHidden: false,
        mobileSidebarOpen: false,
        navGroups: [
          { key: "workspace", label: "Utama" },
          { key: "operations", label: "Operasional" },
          { key: "messages", label: "Komunikasi" },
          { key: "system", label: "Sistem" },
        ],
        navMenus: [
          { key: "overview", group: "workspace", label: "Ringkasan", icon: "fa-solid fa-table-cells-large", description: "Lihat kondisi layanan dan pekerjaan hari ini." },
          { key: "contacts", group: "operations", label: "Pelanggan", icon: "fa-solid fa-users", description: "Kelola data, tagihan, dan akun hotspot pelanggan." },
          { key: "vouchers", group: "operations", label: "Voucher", icon: "fa-solid fa-ticket", description: "Buat satu atau banyak akun voucher hotspot." },
          { key: "revenue", group: "operations", label: "Laporan Pendapatan", icon: "fa-solid fa-chart-line", description: "Periksa pendapatan pelanggan dan voucher berdasarkan rentang tanggal." },
          { key: "reminders", group: "operations", label: "Jadwal", icon: "fa-solid fa-calendar-check", description: "Pantau jadwal pengingat otomatis pelanggan." },
          { key: "monitor-ap", group: "operations", label: "Jaringan", icon: "fa-solid fa-tower-broadcast", description: "Pantau koneksi access point pelanggan." },
          { key: "active-users", group: "operations", label: "User aktif", icon: "fa-solid fa-user-check", description: "Lihat sesi pengguna Hotspot yang sedang tersambung ke MikroTik." },
          { key: "notifications", group: "messages", label: "Kirim pesan", icon: "fa-solid fa-paper-plane", description: "Kirim pesan ke satu pelanggan atau banyak pelanggan." },
          { key: "templates", group: "messages", label: "Template", icon: "fa-solid fa-file-lines", description: "Simpan isi pesan yang sering digunakan." },
          { key: "history", group: "messages", label: "Riwayat pesan", icon: "fa-solid fa-clock-rotate-left", description: "Periksa pesan yang sudah dikirim dan statusnya." },
          { key: "settings", group: "system", label: "Pengaturan", icon: "fa-solid fa-sliders", description: "Atur tarif, notifikasi, backup, dan otomasi." },
          { key: "logs", group: "system", label: "Log sistem", icon: "fa-solid fa-list-check", description: "Periksa proses otomatis dan aktivitas internal." },
        ],
        contacts: [],
        mikrotikProfiles: [],
        mikrotikServers: [],
        hotspotUsers: [],
        apMonitors: [],
        activeHotspotUsers: [],
        activeHotspotCheckedAt: "",
        activeHotspotRouter: "",
        activeHotspotError: "",
        reminders: [],
        sent: [],
        templates: [],
        templateLoadError: "",
        logs: [],
        statusCards: [],
        summaryMetrics: [],
        settingsDirty: false,
        recipientsDirty: false,
        isMobile: window.matchMedia("(max-width: 768px)").matches,
        pollers: [],
        initialized: false,
        pollingStatus: false,
        pollingLogs: false,
        nonCriticalTimer: null,
        hotspotSearchSequence: 0,
        paymentTypeSelection: {},
        arrearsPaymentAmounts: {},
        expandedMessages: {},
        billingPeriod: "",
        revenueDateFrom: "",
        revenueDateTo: "",
        revenueRangeError: "",
        voucherRevenueError: "",
        voucherRevenueRequestId: 0,
        voucherRevenue: {
          dateFrom: "",
          dateTo: "",
          summary: { revenue: 0, costPrice: 0, commission: 0, quantity: 0, profiles: 0 },
          profileSummary: [],
          entries: [],
        },
        voucherResult: null,
        voucherBatches: [],
        voucherRevision: 0,
        voucherHistoryScope: "active",
        selectedVoucherBatchId: "ALL",
        voucherHistoryError: "",
        voucherPage: 1,
        voucherPageSize: 25,
        voucherSelection: {},
        voucherSelectionLimit: 500,
        voucherBulkFailures: [],
        voucherPrintTemplate: "",
        voucherBatchFilters: {
          search: "",
          usage: "ALL",
        },
        voucherStatsError: "",
        voucherStatsLoadedAt: 0,
        voucherStats: {
          summary: { total: 0, used: 0, unused: 0 },
          profiles: [],
        },
        voucherProfiles: [],
        voucherPools: [],
        voucherParentQueues: [],
        voucherExpiryModes: [],
        pageSizes: [10, 25, 50, 100],
        filters: {
          contacts: { search: "", billingCycle: "ALL", apStatus: "ALL", page: 1, pageSize: 10 },
          contactBilling: { search: "", billingCycle: "ALL", status: "ALL", dueStatus: "ALL", page: 1, pageSize: 10 },
          contactHotspot: { search: "", status: "ALL", page: 1, pageSize: 10 },
          revenue: { search: "", status: "ALL", paymentMethod: "ALL", page: 1, pageSize: 10 },
          voucherRevenue: { search: "", profile: "ALL", page: 1, pageSize: 10 },
          monitorAp: { search: "", status: "ALL", linkStatus: "ALL", page: 1, pageSize: 10 },
          activeUsers: { search: "", profile: "ALL", page: 1, pageSize: 25 },
          reminders: { search: "", billingCycle: "ALL", deliveryType: "ALL", schedule: "ALL", page: 1, pageSize: 10 },
          sent: { search: "", status: "ALL", page: 1, pageSize: 10 },
          logs: { page: 1, pageSize: 10 },
        },
        mobileSortFields: {
          "contacts": [
            [
              "name",
              "Nama"
            ],
            [
              "phone",
              "Nomor WhatsApp"
            ],
            [
              "billingCycle",
              "Siklus pembayaran"
            ],
            [
              "linkedAp",
              "AP terkait"
            ],
            [
              "apStatus",
              "Status AP"
            ]
          ],
          "contactBilling": [
            [
              "name",
              "Pelanggan"
            ],
            [
              "phone",
              "Nomor HP"
            ],
            [
              "billingCycle",
              "Langganan"
            ],
            [
              "dueDate",
              "Jatuh tempo"
            ],
            [
              "dueStatus",
              "Status jatuh tempo"
            ],
            [
              "amount",
              "Nominal bulanan"
            ],
            [
              "amountSource",
              "Sumber nominal"
            ],
            [
              "currentPayment",
              "Status paket"
            ],
            [
              "lastPayment",
              "Pembayaran terakhir"
            ]
          ],
          "contactHotspot": [
            [
              "name",
              "Pelanggan"
            ],
            [
              "phone",
              "Nomor HP"
            ],
            [
              "username",
              "Username"
            ],
            [
              "profile",
              "Profile"
            ],
            [
              "ipBinding",
              "IP Binding"
            ],
            [
              "hotspotAccess",
              "Akses Hotspot"
            ],
            [
              "ipBindingAccess",
              "Akses IP Binding"
            ],
            [
              "scheduleStatus",
              "Status jadwal"
            ],
            [
              "scheduleAt",
              "Waktu jadwal"
            ],
            [
              "graceAt",
              "Batas masa tenggang"
            ],
            [
              "linkedAp",
              "AP terkait"
            ],
            [
              "apStatus",
              "Status AP"
            ]
          ],
          "voucherProfiles": [
            [
              "name",
              "Profile"
            ],
            [
              "validity",
              "Masa berlaku"
            ],
            [
              "expiredMode",
              "Aturan expired"
            ],
            [
              "status",
              "Status"
            ]
          ],
          "voucherStats": [
            [
              "profile",
              "Profile"
            ],
            [
              "validity",
              "Masa berlaku"
            ],
            [
              "total",
              "Total voucher"
            ],
            [
              "used",
              "Terpakai"
            ],
            [
              "unused",
              "Belum terpakai"
            ]
          ],
          "revenue": [
            [
              "name",
              "Pelanggan"
            ],
            [
              "period",
              "Periode"
            ],
            [
              "status",
              "Status"
            ],
            [
              "paymentType",
              "Jenis pembayaran"
            ],
            [
              "paymentMethod",
              "Metode pembayaran"
            ],
            [
              "amount",
              "Pendapatan"
            ],
            [
              "paymentDate",
              "Tanggal tercatat"
            ]
          ],
          "voucherRevenue": [
            [
              "username",
              "Voucher"
            ],
            [
              "profile",
              "Profile"
            ],
            [
              "amount",
              "Harga jual"
            ],
            [
              "costPrice",
              "HPP"
            ],
            [
              "commission",
              "Keuntungan"
            ],
            [
              "validity",
              "Masa berlaku"
            ],
            [
              "usedAt",
              "Tanggal digunakan"
            ]
          ],
          "monitorAp": [
            [
              "host",
              "Host AP"
            ],
            [
              "status",
              "Status"
            ],
            [
              "customers",
              "Pelanggan"
            ],
            [
              "linkStatus",
              "Sinkronisasi"
            ],
            [
              "since",
              "Since"
            ],
            [
              "interval",
              "Interval"
            ],
            [
              "timeout",
              "Timeout"
            ],
            [
              "comment",
              "Comment"
            ]
          ],
          "activeUsers": [
            ["username", "Username"],
            ["profile", "Profile"],
            ["address", "Alamat IP"],
            ["macAddress", "Alamat MAC"],
            ["uptime", "Waktu tersambung"],
            ["server", "Server"]
          ],
          "reminders": [
            [
              "contact",
              "Tujuan"
            ],
            [
              "billingCycle",
              "Siklus"
            ],
            [
              "reminderType",
              "Jenis pengingat"
            ],
            [
              "deliveryAt",
              "Waktu kirim"
            ],
            [
              "referenceAt",
              "Batas layanan"
            ],
            [
              "template",
              "Template"
            ],
            [
              "message",
              "Pesan"
            ]
          ],
          "sent": [
            [
              "contact",
              "Tujuan"
            ],
            [
              "sentAt",
              "Terkirim"
            ],
            [
              "status",
              "Status"
            ],
            [
              "message",
              "Pesan"
            ]
          ]
        },
        sorts: {
          contacts: { key: "", direction: "" },
          contactBilling: { key: "", direction: "" },
          contactHotspot: { key: "", direction: "" },
          voucherProfiles: { key: "", direction: "" },
          voucherStats: { key: "", direction: "" },
          revenue: { key: "", direction: "" },
          voucherRevenue: { key: "", direction: "" },
          monitorAp: { key: "", direction: "" },
          activeUsers: { key: "", direction: "" },
          reminders: { key: "", direction: "" },
          sent: { key: "", direction: "" },
        },
        forms: {
          manual: { contactId: "", phoneNumber: "", templateName: "", message: "", expiresInHours: "24" },
          broadcast: { title: "", templateName: "", message: "", expiresInHours: "24" },
          recipients: "",
          contact: {
            id: "",
            name: "",
            phoneNumber: "",
            linkedApHost: "",
            billingCycle: "PREPAID",
            paymentMethod: "",
            mikrotikUsername: "",
            mikrotikProfile: "",
            mikrotikPassword: "",
            createHotspotAccount: true,
            sendCredentials: true,
            hotspotReactivationEnabled: false,
            hotspotReactivationDate: "",
            hotspotReactivationTime: "",
          },
          contactEdit: {
            id: "",
            name: "",
            phoneNumber: "",
            linkedApHost: "",
            billingCycle: "PREPAID",
            mikrotikUsername: "",
            mikrotikProfile: "",
            mikrotikPassword: "",
            hotspotReactivationEnabled: false,
            hotspotReactivationDate: "",
            hotspotReactivationTime: "",
          },
          hotspotAccount: {
            contactId: "",
            macAddresses: [],
            newMacAddress: "",
            username: "",
            profile: "",
            password: "",
            sendCredentials: true,
          },
          hotspotSchedule: {
            contactId: "",
            mode: "NONE",
            date: "",
            time: "00:00",
          },
          voucher: {
            generationType: "SINGLE",
            username: "",
            password: "",
            quantity: 10,
            credentialMode: "SEPARATE",
            codeLength: 6,
            prefix: "",
            characterSet: "LOWER",
            profile: "",
            server: "all",
            limitUptime: "",
            dataLimit: "",
            dataUnit: "MB",
            comment: "",
          },
          voucherProfile: {
            originalName: "",
            name: "",
            sharedUsers: 1,
            rateLimit: "",
            addressPool: "none",
            parentQueue: "none",
            expiredMode: "rem",
            validity: "1d",
            costPrice: 0,
            sellingPrice: 0,
            commission: 0,
            lockUser: false,
          },
          template: { name: "", content: "" },
          settings: {
            dashboardTitle: "",
            appBrandName: "Reminder Bot",
            appBrandSubtitle: "Operasional pelanggan",
            companyName: "",
            supportSignature: "",
            apDownMessageTemplate: "",
            customerAccountMessageTemplate: "",
            prepaidPackagePaymentMessageTemplate: "",
            paymentHotspotAccountMessageTemplate: "",
            paymentIpBindingAccessMessageTemplate: "",
            prepaidPackageReminderMessageTemplate: "",
            timezone: "",
            hotspotIsolationGraceDays: 0,
            notifyContactsOnApDown: true,
            notifyAdminsOnDelivery: false,
            notifyAdminsOnConnectionChange: false,
            waRandomDelayMinSeconds: 2,
            waRandomDelayMaxSeconds: 5,
            enableMikrotikBackupToWa: false,
            mikrotikBackupTime: "02:00",
            databaseBackupTime: "02:00",
            enableDatabaseBackupToTelegram: false,
            mikrotikBackupTimezone: "Asia/Jakarta",
            profileMonthlyAmounts: {},
          },
        },

  };
}
