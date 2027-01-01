const SESSION_KEY = "money-system-session";
const SESSION_NAME_KEY = "money-system-username";
const FIRST_USERNAME = "abdo";

const state = { expenses: [], collections: [] };
let db = null;
let cloudReady = false;
let expensesReady = false;
let collectionsReady = false;
let serverConfirmed = false;
let expensesBackfilled = false;
let userIdsAssigned = false;
let expenseUnsub = null;
let collectionUnsub = null;
let currentUser = null;

const monthlyTotal = document.getElementById("monthly-total");
const monthlyNote = document.getElementById("monthly-note");
const expensesLeft = document.getElementById("expenses-left");
const expensesNote = document.getElementById("expenses-note");
const collectionsLeft = document.getElementById("collections-left");
const collectionsNote = document.getElementById("collections-note");
const expenseList = document.getElementById("expense-list");
const collectionList = document.getElementById("collection-list");
const collectionDueList = document.getElementById("collection-due-list");
const collectionCurrentPanel = document.getElementById("collection-current-panel");
const collectionDuePanel = document.getElementById("collection-due-panel");
const calendarList = document.getElementById("calendar-list");
const calendarMonthDetail = document.getElementById("calendar-month-detail");
let selectedCalendarStamp = null;
const syncStatus = document.getElementById("sync-status");

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((item) => item.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById("expenses").classList.toggle("hidden", tab.dataset.tab !== "expenses");
    document.getElementById("calendar").classList.toggle("hidden", tab.dataset.tab !== "calendar");
    document.getElementById("collections").classList.toggle("hidden", tab.dataset.tab !== "collections");
    document.getElementById("tricount").classList.toggle("hidden", tab.dataset.tab !== "tricount");
    if (tab.dataset.tab === "tricount") hideTricountPanels();
  });
});

document.querySelectorAll(".collection-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".collection-tab").forEach((item) => item.classList.remove("active"));
    tab.classList.add("active");
    const showDue = tab.dataset.collectionTab === "due";
    if (collectionCurrentPanel) collectionCurrentPanel.hidden = showDue;
    if (collectionDuePanel) collectionDuePanel.hidden = !showDue;
  });
});

function hideTricountPanels() {
  document.querySelectorAll(".tricount-tab").forEach((tab) => tab.classList.remove("active"));
  document.querySelectorAll(".tricount-panel").forEach((panel) => {
    panel.hidden = true;
  });
}

document.querySelectorAll(".tricount-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    const panel = document.getElementById(`tricount-${tab.dataset.tricountTab}`);
    const isOpen = tab.classList.contains("active") && panel && !panel.hidden;
    if (isOpen) {
      hideTricountPanels();
      return;
    }
    document.querySelectorAll(".tricount-tab").forEach((item) => item.classList.remove("active"));
    tab.classList.add("active");
    document.querySelectorAll(".tricount-panel").forEach((item) => {
      item.hidden = item.id !== `tricount-${tab.dataset.tricountTab}`;
    });
  });
});

calendarList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-stamp]");
  if (!button) return;
  const stamp = Number(button.dataset.stamp);
  selectedCalendarStamp = selectedCalendarStamp === stamp ? null : stamp;
  renderCalendar();
  if (selectedCalendarStamp !== null && calendarMonthDetail) {
    calendarMonthDetail.scrollIntoView({ block: "nearest" });
  }
});

document.getElementById("expense-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const person = form.person.value.trim();
  const description = form.description.value.trim();
  const monthly = Number(form.monthly.value);
  const cap = Number(form.cap.value);
  if (!person || monthly <= 0 || cap <= 0) return;
  const expense = normalizeExpense({
    id: crypto.randomUUID(),
    person,
    description,
    monthly,
    cap,
    paid: 0,
    lastPayment: 0,
    userIds: [currentUserId()],
  });
  state.expenses.push(expense);
  form.reset();
  render();
  await persistExpense(expense);
});

document.getElementById("collection-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const name = form.name.value.trim();
  const months = Number(form.months.value);
  const monthly = Number(form.monthly.value);
  const lastMonth = form.lastMonth.value;
  if (!name || months <= 0 || monthly <= 0 || !lastMonth) return;
  const existingId = form.collectionId.value;
  const collection = existingId
    ? state.collections.find((item) => item.id === existingId)
    : null;
  if (collection) {
    collection.name = name;
    collection.remainingMonths = months;
    collection.monthly = monthly;
    collection.lastMonth = lastMonth;
  } else {
    state.collections.push({
      id: crypto.randomUUID(),
      name,
      remainingMonths: months,
      monthly,
      lastMonth,
      userIds: [currentUserId()],
    });
  }
  resetCollectionForm();
  render();
  await persistCollection(collection || state.collections[state.collections.length - 1]);
});

expenseList.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const expense = state.expenses.find((item) => item.id === button.dataset.id);
  if (!expense) return;
  if (button.dataset.action === "pay") {
    const payment = expenseDue(expense);
    if (payment <= 0) return;
    const month = currentMonthKey();
    const continuation = normalizeSchedule(expense.continuationSchedule);
    const continuationEntry = continuation.find((item) => item.month === month && !item.paid);
    if (continuationEntry) {
      expense.continuationSchedule = continuation.map((item) => (
        item.month === month ? { ...item, paid: true } : item
      ));
    } else if (hasInstallmentSchedule(expense)) {
      expense.schedule = expense.schedule.map((item) => (
        item.month === month ? { ...item, paid: true } : item
      ));
      expense.paid = schedulePaid(expense);
      expense.remaining = scheduleRemaining(expense);
      expense.remainingMonths = scheduleRemainingMonths(expense);
    } else {
      expense.paid = Math.min(Number(expense.cap) || 0, (Number(expense.paid) || 0) + payment);
      expense.remaining = Math.max((Number(expense.cap) || 0) - expense.paid, 0);
      expense.remainingMonths = Math.max((Number(expense.remainingMonths) || 0) - 1, 0);
    }
    expense.lastPayment = payment;
    expense.lastPaymentAt = new Date().toISOString();
    render();
    await persistExpense(expense);
    return;
  }
  if (button.dataset.action === "delete") {
    state.expenses = state.expenses.filter((item) => item.id !== expense.id);
    render();
    await removeExpense(expense.id);
  }
});

async function handleCollectionListClick(event) {
  const button = event.target.closest("button");
  if (!button) return;
  const collection = state.collections.find((item) => item.id === button.dataset.id);
  if (!collection) return;
  if (button.dataset.action === "pay" && remainingMonths(collection) > 0 && collectionDueThisMonth(collection)) {
    collection.remainingMonths = remainingMonths(collection) - 1;
    if (remainingMonths(collection) <= 0) {
      state.collections = state.collections.filter((item) => item.id !== collection.id);
      render();
      await removeCollection(collection.id);
      return;
    }
    render();
    await persistCollection(collection);
    return;
  }
  if (button.dataset.action === "edit") {
    fillCollectionForm(collection);
    return;
  }
  if (button.dataset.action === "delete") {
    const confirmed = await confirmDeleteMoneyGroup();
    if (!confirmed) return;
    state.collections = state.collections.filter((item) => item.id !== collection.id);
    render();
    await removeCollection(collection.id);
  }
}

function confirmDeleteMoneyGroup() {
  const overlay = document.getElementById("delete-confirm-overlay");
  const yesButton = document.getElementById("delete-confirm-yes");
  const noButton = document.getElementById("delete-confirm-no");
  if (!overlay || !yesButton || !noButton) return Promise.resolve(false);
  overlay.hidden = false;
  overlay.classList.remove("hidden");
  yesButton.focus();
  return new Promise((resolve) => {
    const finish = (confirmed) => {
      overlay.hidden = true;
      overlay.classList.add("hidden");
      yesButton.removeEventListener("click", onYes);
      noButton.removeEventListener("click", onNo);
      overlay.removeEventListener("click", onOverlay);
      document.removeEventListener("keydown", onKey);
      resolve(confirmed);
    };
    const onYes = () => finish(true);
    const onNo = () => finish(false);
    const onOverlay = (event) => {
      if (event.target === overlay) finish(false);
    };
    const onKey = (event) => {
      if (event.key === "Escape") finish(false);
    };
    yesButton.addEventListener("click", onYes);
    noButton.addEventListener("click", onNo);
    overlay.addEventListener("click", onOverlay);
    document.addEventListener("keydown", onKey);
  });
}

collectionList.addEventListener("click", handleCollectionListClick);
if (collectionDueList) collectionDueList.addEventListener("click", handleCollectionListClick);

function normalizeSchedule(schedule) {
  if (!Array.isArray(schedule)) return [];
  return schedule
    .map((item) => ({
      month: String(item.month || "").trim(),
      amount: Math.max(Number(item.amount) || 0, 0),
      paid: Boolean(item.paid),
    }))
    .filter((item) => item.month && item.amount > 0);
}

function hasInstallmentSchedule(expense) {
  return Array.isArray(expense.schedule) && expense.schedule.length > 0;
}

function schedulePaid(expense) {
  return normalizeSchedule(expense.schedule)
    .filter((item) => item.paid)
    .reduce((sum, item) => sum + item.amount, 0);
}

function scheduleRemaining(expense) {
  return normalizeSchedule(expense.schedule)
    .filter((item) => !item.paid)
    .reduce((sum, item) => sum + item.amount, 0);
}

function scheduleRemainingMonths(expense) {
  return normalizeSchedule(expense.schedule).filter((item) => !item.paid).length;
}

function currentMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function normalizeExpense(expense) {
  const schedule = normalizeSchedule(expense.schedule);
  const continuationSchedule = normalizeSchedule(expense.continuationSchedule);
  const monthly = Number(expense.monthly) || 0;
  const cap = schedule.length
    ? schedule.reduce((sum, item) => sum + item.amount, 0)
    : Number(expense.cap) || 0;
  const paid = schedule.length ? schedulePaid({ schedule }) : Number(expense.paid) || 0;
  const remaining = schedule.length
    ? scheduleRemaining({ schedule })
    : Number.isFinite(Number(expense.remaining))
      ? Math.max(Number(expense.remaining) || 0, 0)
      : Math.max(cap - paid, 0);
  const remainingMonths = schedule.length
    ? scheduleRemainingMonths({ schedule })
    : Number.isFinite(Number(expense.remainingMonths))
      ? Math.max(Number(expense.remainingMonths) || 0, 0)
      : computedRemainingMonths({ ...expense, monthly, cap, paid, remaining });
  return {
    ...expense,
    monthly,
    cap,
    paid,
    remaining,
    remainingMonths,
    schedule,
    continuationSchedule,
    lastPayment: Number(expense.lastPayment) || 0,
    lastPaymentAt: expense.lastPaymentAt || "",
    userIds: recordUserIds(expense).length ? recordUserIds(expense) : [currentUserId()].filter(Boolean),
  };
}

function expenseRecord(expense) {
  const normalized = normalizeExpense(expense);
  return {
    person: normalized.person || "",
    description: normalized.description || "",
    monthly: normalized.monthly,
    cap: normalized.cap,
    paid: normalized.paid,
    remaining: normalized.remaining,
    remainingMonths: normalized.remainingMonths,
    lastPayment: normalized.lastPayment,
    lastPaymentAt: normalized.lastPaymentAt,
    userIds: normalized.userIds,
    updatedAt: new Date().toISOString(),
    ...(normalized.schedule.length ? { schedule: normalized.schedule } : {}),
    ...(normalized.continuationSchedule.length ? { continuationSchedule: normalized.continuationSchedule } : {}),
  };
}

function currentUserId() {
  return String((currentUser && currentUser.id) || sessionStorage.getItem(SESSION_KEY) || "").trim();
}

function recordUserIds(record) {
  const ids = [];
  if (Array.isArray(record.userIds)) {
    record.userIds.forEach((id) => {
      const value = String(id || "").trim();
      if (value && !ids.includes(value)) ids.push(value);
    });
  }
  return ids;
}

function collectionOwnerId(record) {
  const ids = recordUserIds(record);
  return ids.length === 1 ? ids[0] : "";
}

function belongsToCurrentUser(record) {
  return recordUserIds(record).includes(currentUserId());
}

function collectionBelongsToCurrentUser(record) {
  return recordUserIds(record).includes(currentUserId());
}

function userExpensesQuery() {
  return expensesRef().where("userIds", "array-contains", currentUserId());
}

function userCollectionsQuery() {
  return collectionsRef().where("userIds", "array-contains", currentUserId());
}

function usersRef() {
  return db.collection("users");
}

function stopCloudListeners() {
  if (expenseUnsub) expenseUnsub();
  if (collectionUnsub) collectionUnsub();
  expenseUnsub = null;
  collectionUnsub = null;
}

function setStatus(message) {
  if (!syncStatus) return;
  syncStatus.textContent = message;
}

function noteSnapshot(snapshot) {
  if (!snapshot.metadata.fromCache) {
    serverConfirmed = true;
    setStatus("Synced with Firebase.");
    return;
  }
  if (!serverConfirmed) {
    setStatus("Showing saved Firebase data. Waiting for the network…");
  }
}

function firebaseConfigured() {
  const config = window.MONEY_SYSTEM_FIREBASE;
  if (!config) return false;
  return ["apiKey", "authDomain", "projectId", "appId"].every((key) => {
    const value = String(config[key] || "");
    return value && !value.startsWith("PASTE_");
  });
}

function expensesRef() {
  return db.collection("expenses");
}

function collectionsRef() {
  return db.collection("money-groups");
}

async function persistExpense(expense) {
  if (!cloudReady) {
    setStatus("Firebase is not ready. This change was not saved.");
    return;
  }
  try {
    await expensesRef().doc(expense.id).set(expenseRecord(expense));
    setStatus("Saved to Firebase.");
  } catch (error) {
    console.warn(error);
    setStatus("Could not save this change to Firebase.");
  }
}

async function persistCollection(collection) {
  if (!cloudReady) {
    setStatus("Firebase is not ready. This change was not saved.");
    return;
  }
  try {
    await collectionsRef().doc(collection.id).set({
      name: collection.name,
      remainingMonths: remainingMonths(collection),
      remaining: collectionRemainingAmount(collection),
      monthly: collection.monthly,
      lastMonth: collection.lastMonth || "",
      userIds: [collectionOwnerId(collection) || currentUserId()],
      updatedAt: new Date().toISOString(),
    });
    setStatus("Saved to Firebase.");
  } catch (error) {
    console.warn(error);
    setStatus("Could not save this change to Firebase.");
  }
}

async function removeExpense(id) {
  if (!cloudReady) {
    setStatus("Firebase is not ready. This delete was not saved.");
    return;
  }
  try {
    const doc = await expensesRef().doc(id).get();
    if (doc.exists && !belongsToCurrentUser(doc.data() || {})) {
      setStatus("This expense belongs to another user.");
      return;
    }
    await expensesRef().doc(id).delete();
    setStatus("Deleted from Firebase.");
  } catch (error) {
    console.warn(error);
    setStatus("Could not delete this item from Firebase.");
  }
}

async function removeCollection(id) {
  if (!cloudReady) {
    setStatus("Firebase is not ready. This delete was not saved.");
    return;
  }
  try {
    const doc = await collectionsRef().doc(id).get();
    if (doc.exists && !collectionBelongsToCurrentUser(doc.data() || {})) {
      setStatus("This جمعية belongs to another user.");
      return;
    }
    await collectionsRef().doc(id).delete();
    setStatus("Deleted from Firebase.");
  } catch (error) {
    console.warn(error);
    setStatus("Could not delete this item from Firebase.");
  }
}

async function backfillExpenseFields(rawExpenses) {
  if (!cloudReady || !expensesReady || expensesBackfilled) return;
  expensesBackfilled = true;
  for (const expense of rawExpenses) {
    const missing = !Number.isFinite(Number(expense.remaining))
      || !Number.isFinite(Number(expense.remainingMonths))
      || expense.lastPayment === undefined
      || expense.lastPayment === null
      || !recordUserIds(expense).length;
    if (!missing) continue;
    await persistExpense(normalizeExpense({ ...expense, userIds: recordUserIds(expense).length ? recordUserIds(expense) : [currentUserId()] }));
  }
}

async function firstUserId() {
  const snap = await usersRef().where("username", "==", FIRST_USERNAME).limit(1).get({ source: "server" });
  if (snap.empty) return "";
  const doc = snap.docs[0];
  return String(doc.data().id || doc.id);
}

async function assignExistingRecordsToFirstUser() {
  if (!cloudReady || userIdsAssigned) return;
  userIdsAssigned = true;
  const ownerId = await firstUserId();
  if (!ownerId) return;
  const [expenseSnap, collectionSnap] = await Promise.all([
    expensesRef().get({ source: "server" }),
    collectionsRef().get({ source: "server" }),
  ]);
  for (const doc of expenseSnap.docs) {
    if (recordUserIds(doc.data() || {}).length) continue;
    await doc.ref.update({ userIds: [ownerId] });
  }
  for (const doc of collectionSnap.docs) {
    if (recordUserIds(doc.data() || {}).length) continue;
    await doc.ref.update({ userIds: [ownerId] });
  }
}

function listenForCurrentUser() {
  stopCloudListeners();
  expensesReady = false;
  collectionsReady = false;
  expensesBackfilled = false;
  setStatus("Loading from Firebase…");

  expenseUnsub = userExpensesQuery().onSnapshot(
    { includeMetadataChanges: true },
    async (snapshot) => {
      const rawExpenses = snapshot.docs
        .map((doc) => ({ id: doc.id, ...doc.data() }))
        .filter((expense) => belongsToCurrentUser(expense));
      state.expenses = rawExpenses.map((expense) => normalizeExpense(expense));
      expensesReady = true;
      render();
      noteSnapshot(snapshot);
      await backfillExpenseFields(rawExpenses);
      await removePaidOffItems();
    },
    (error) => {
      console.warn(error);
      setStatus("Firebase could not read expenses. Check Firestore and the security rules.");
    },
  );

  collectionUnsub = userCollectionsQuery().onSnapshot(
    { includeMetadataChanges: true },
    async (snapshot) => {
      state.collections = snapshot.docs
        .map((doc) => normalizeCollection({ id: doc.id, ...doc.data() }))
        .filter((collection) => collectionBelongsToCurrentUser(collection));
      collectionsReady = true;
      render();
      noteSnapshot(snapshot);
      await removePaidOffItems();
    },
    (error) => {
      console.warn(error);
      setStatus("Firebase could not read الجمعيات. Check Firestore and the security rules.");
    },
  );

  userExpensesQuery().limit(1).get({ source: "server" }).then(() => {
    serverConfirmed = true;
    setStatus("Loaded from Firebase.");
  }).catch((error) => {
    console.warn(error);
    setStatus("Waiting for Firebase. The app reads data from Firebase, not from this device.");
  });
}

async function startCloud() {
  if (!firebaseConfigured()) {
    setStatus("Firebase is not configured. Data stays on this device only. Paste your keys into firebase-config.js.");
    return;
  }
  if (!window.firebase) {
    setStatus("Firebase could not load. Data stays on this device until the connection is available.");
    return;
  }
  try {
    if (!db) {
      firebase.initializeApp(window.MONEY_SYSTEM_FIREBASE);
      db = firebase.firestore();
      try {
        await db.enablePersistence();
      } catch (error) {
        console.warn("Offline cache unavailable", error);
      }
    }
    cloudReady = true;
    await assignExistingRecordsToFirstUser();
    listenForCurrentUser();
  } catch (error) {
    console.warn(error);
    cloudReady = false;
    setStatus("Could not connect to Firebase. Data was not loaded from this device.");
  }
}

function money(value) {
  return `${Math.round(value).toLocaleString("en-EG")} EGP`;
}

function summaryAmount(value) {
  return Math.round(value).toLocaleString("en-EG");
}

function normalizeCollection(collection) {
  const userIds = recordUserIds(collection);
  if (Number.isFinite(Number(collection.remainingMonths))) {
    const { userId, ...rest } = collection;
    return {
      ...rest,
      remainingMonths: Math.max(Number(collection.remainingMonths) || 0, 0),
      userIds,
    };
  }
  const total = Number(collection.totalMonths) || 0;
  const paid = Number(collection.paidMonths) || 0;
  return {
    id: collection.id,
    name: collection.name,
    monthly: collection.monthly,
    remainingMonths: Math.max(total - paid, 0),
    lastMonth: collection.lastMonth || "",
    userIds,
  };
}

function formatLastMonth(value) {
  if (!value) return "";
  const [year, month] = String(value).split("-");
  const date = new Date(Number(year), Number(month) - 1, 1);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("en-US", { month: "long", year: "numeric" });
}

function resetCollectionForm() {
  const form = document.getElementById("collection-form");
  form.reset();
  form.collectionId.value = "";
  document.getElementById("collection-form-title").textContent = "Add to الجمعيات";
}

function fillCollectionForm(collection) {
  const form = document.getElementById("collection-form");
  form.collectionId.value = collection.id;
  form.name.value = collection.name || "";
  form.months.value = remainingMonths(collection) || "";
  form.monthly.value = collection.monthly || "";
  form.lastMonth.value = collection.lastMonth || "";
  document.getElementById("collection-form-title").textContent = "Edit جمعية";
  form.name.focus();
}

function remainingMonths(collection) {
  return Math.max(Number(collection.remainingMonths) || 0, 0);
}

function collectionRemainingAmount(collection) {
  return remainingMonths(collection) * (Number(collection.monthly) || 0);
}

function continuationRemaining(expense) {
  return normalizeSchedule(expense.continuationSchedule)
    .filter((item) => !item.paid)
    .reduce((sum, item) => sum + item.amount, 0);
}

function continuationRemainingMonths(expense) {
  return normalizeSchedule(expense.continuationSchedule).filter((item) => !item.paid).length;
}

function expenseRemaining(expense) {
  const continuation = continuationRemaining(expense);
  if (hasInstallmentSchedule(expense)) return scheduleRemaining(expense) + continuation;
  if (Number.isFinite(Number(expense.remaining))) {
    return Math.max(Number(expense.remaining) || 0, 0) + continuation;
  }
  return Math.max((Number(expense.cap) || 0) - (Number(expense.paid) || 0), 0) + continuation;
}

function computedRemainingMonths(expense) {
  const total = totalInstallments(expense);
  const paidCount = Math.min(paidInstallments(expense), total || paidInstallments(expense));
  if (total > 0) return Math.max(total - paidCount, 0);
  const monthly = Number(expense.monthly) || 0;
  let left = expenseRemaining(expense);
  let remainingCount = 0;
  if (monthly <= 0) return 0;
  while (left > 0) {
    left -= Math.min(monthly, left);
    remainingCount += 1;
  }
  return remainingCount;
}

function expenseRemainingMonths(expense) {
  const continuation = continuationRemainingMonths(expense);
  if (hasInstallmentSchedule(expense)) return scheduleRemainingMonths(expense) + continuation;
  if (Number.isFinite(Number(expense.remainingMonths))) {
    return Math.max(Number(expense.remainingMonths) || 0, 0) + continuation;
  }
  return computedRemainingMonths(expense) + continuation;
}

function currentMonthStamp() {
  const now = new Date();
  return monthStamp(now.getFullYear(), now.getMonth());
}

function continuationPayments(expense) {
  return normalizeSchedule(expense.continuationSchedule).map((item) => ({
    stamp: monthValueToStamp(item.month),
    amount: item.amount,
    paid: item.paid,
  })).filter((item) => item.stamp !== null);
}

function expenseSchedule(expense) {
  if (hasInstallmentSchedule(expense)) {
    return normalizeSchedule(expense.schedule).map((item) => ({
      stamp: monthValueToStamp(item.month),
      amount: item.amount,
      paid: item.paid,
    })).filter((item) => item.stamp !== null).concat(continuationPayments(expense));
  }
  const monthly = Number(expense.monthly) || 0;
  const cap = Number(expense.cap) || 0;
  if (monthly <= 0 || cap <= 0) return continuationPayments(expense);
  const total = totalInstallments(expense) || Math.ceil(cap / monthly);
  const paidCount = Math.min(paidInstallments(expense), total);
  const text = String(expense.description || "");
  const lastMatch = text.match(/last\s+([A-Za-z]+)\s+(\d{4})/i);
  const firstMatch = text.match(/first\s+([A-Za-z]+)\s+(\d{4})/i);
  const lastStamp = lastMatch ? parseMonthYear(lastMatch[1], lastMatch[2]) : null;
  const firstStamp = firstMatch ? parseMonthYear(firstMatch[1], firstMatch[2]) : null;
  let startStamp;
  if (firstStamp !== null) startStamp = firstStamp;
  else if (lastStamp !== null) startStamp = lastStamp - total + 1;
  else startStamp = currentMonthStamp() - paidCount;

  const payments = [];
  let left = cap;
  for (let index = 0; index < total && left > 0; index += 1) {
    const amount = Math.min(monthly, left);
    payments.push({
      stamp: startStamp + index,
      amount,
      paid: index < paidCount,
    });
    left -= amount;
  }
  return payments.concat(continuationPayments(expense));
}

function currentMonthEntry(expense) {
  return expenseSchedule(expense).find((item) => item.stamp === currentMonthStamp()) || null;
}

function expenseHiddenFromList(expense) {
  if (expenseRemaining(expense) <= 0) return true;
  const entry = currentMonthEntry(expense);
  if (!entry) return true;
  return Boolean(entry.paid);
}

function expensesForMonth(stamp) {
  return state.expenses
    .map((expense) => {
      const entry = expenseSchedule(expense).find((item) => item.stamp === stamp);
      return entry && !entry.paid ? { expense, entry } : null;
    })
    .filter(Boolean);
}

function monthValueToStamp(value) {
  const [year, month] = String(value || "").split("-");
  const yearNumber = Number(year);
  const monthNumber = Number(month);
  if (!yearNumber || !monthNumber) return null;
  return monthStamp(yearNumber, monthNumber - 1);
}

function collectionCalendarStamps(collection) {
  if (!collectionBelongsToCurrentUser(collection)) return [];
  const lastStamp = monthValueToStamp(collection.lastMonth);
  const count = remainingMonths(collection);
  if (lastStamp === null || count <= 0) return [];
  const startStamp = lastStamp - count + 1;
  const stamps = [];
  for (let stamp = startStamp; stamp <= lastStamp; stamp += 1) stamps.push(stamp);
  return stamps;
}

function collectionsForMonth(stamp) {
  return state.collections.filter((collection) => collectionCalendarStamps(collection).includes(stamp));
}

function collectionNextUnpaidStamp(collection) {
  const stamps = collectionCalendarStamps(collection);
  return stamps.length ? stamps[0] : null;
}

function collectionDueThisMonth(collection) {
  if (!collectionBelongsToCurrentUser(collection) || collectionIsIncomplete(collection)) return false;
  return collectionNextUnpaidStamp(collection) === currentMonthStamp();
}

function collectionsDueThisMonth() {
  return state.collections.filter((collection) => collectionDueThisMonth(collection));
}

function expenseDue(expense) {
  const entry = currentMonthEntry(expense);
  if (!entry || entry.paid) return 0;
  return entry.amount;
}

const MONTH_INDEX = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2,
  apr: 3, april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6,
  aug: 7, august: 7, sep: 8, sept: 8, september: 8, oct: 9, october: 9,
  nov: 10, november: 10, dec: 11, december: 11,
};

function monthStamp(year, monthIndex) {
  return year * 12 + monthIndex;
}

function stampParts(stamp) {
  return { year: Math.floor(stamp / 12), monthIndex: stamp % 12 };
}

function formatMonthStamp(stamp) {
  const { year, monthIndex } = stampParts(stamp);
  return new Date(year, monthIndex, 1).toLocaleString("en-US", { month: "long", year: "numeric" });
}

function parseMonthYear(name, year) {
  const monthIndex = MONTH_INDEX[String(name || "").toLowerCase()];
  const yearNumber = Number(year);
  if (monthIndex === undefined || !yearNumber) return null;
  return monthStamp(yearNumber, monthIndex);
}

function paidInstallments(expense) {
  const monthly = Number(expense.monthly) || 0;
  const paid = Number(expense.paid) || 0;
  if (monthly <= 0 || paid <= 0) return 0;
  return Math.max(Math.round(paid / monthly), 0);
}

function totalInstallments(expense) {
  const text = String(expense.description || "");
  const match = text.match(/(\d+)\s+months?/i);
  if (match) return Number(match[1]);
  const monthly = Number(expense.monthly) || 0;
  const cap = Number(expense.cap) || 0;
  if (monthly <= 0 || cap <= 0) return 0;
  return Math.ceil(cap / monthly);
}

function expensePaymentMonths(expense) {
  const remainingMoneyStart = expenseRemaining(expense);
  if (remainingMoneyStart <= 0) return [];
  const monthly = Number(expense.monthly) || 0;
  if (monthly <= 0) return [];

  const total = totalInstallments(expense);
  const paidCount = Math.min(paidInstallments(expense), total || paidInstallments(expense));
  let remainingCount = expenseRemainingMonths(expense);
  if (!remainingCount) {
    remainingCount = total > 0 ? Math.max(total - paidCount, 0) : 0;
  }
  if (!remainingCount) {
    let left = remainingMoneyStart;
    while (left > 0) {
      left -= Math.min(monthly, left);
      remainingCount += 1;
    }
  }

  const text = String(expense.description || "");
  const lastMatch = text.match(/last\s+([A-Za-z]+)\s+(\d{4})/i);
  const firstMatch = text.match(/first\s+([A-Za-z]+)\s+(\d{4})/i);
  const lastStamp = lastMatch ? parseMonthYear(lastMatch[1], lastMatch[2]) : null;
  const firstStamp = firstMatch ? parseMonthYear(firstMatch[1], firstMatch[2]) : null;
  const now = new Date();
  const currentStamp = monthStamp(now.getFullYear(), now.getMonth());

  let startStamp;
  if (lastStamp !== null) startStamp = lastStamp - remainingCount + 1;
  else if (firstStamp !== null) startStamp = firstStamp + paidCount;
  else startStamp = currentStamp;

  const payments = [];
  let left = remainingMoneyStart;
  for (let index = 0; index < remainingCount && left > 0; index += 1) {
    const amount = Math.min(monthly, left);
    payments.push({ stamp: startStamp + index, amount });
    left -= amount;
  }
  return payments;
}

function calendarMonths() {
  const currentStamp = currentMonthStamp();
  const totals = new Map();
  let lastStamp = currentStamp;

  state.expenses.forEach((expense) => {
    expenseSchedule(expense).forEach((payment) => {
      if (payment.stamp < currentStamp || payment.paid) return;
      const current = totals.get(payment.stamp) || { total: 0, plans: 0, paidPlans: 0 };
      current.total += payment.amount;
      current.plans += 1;
      totals.set(payment.stamp, current);
      if (payment.stamp > lastStamp) lastStamp = payment.stamp;
    });
  });

  state.collections.forEach((collection) => {
    collectionCalendarStamps(collection).forEach((stamp) => {
      if (stamp < currentStamp) return;
      const current = totals.get(stamp) || { total: 0, plans: 0, paidPlans: 0 };
      current.total += Number(collection.monthly) || 0;
      current.plans += 1;
      totals.set(stamp, current);
      if (stamp > lastStamp) lastStamp = stamp;
    });
  });

  const months = [];
  for (let stamp = currentStamp; stamp <= lastStamp; stamp += 1) {
    const entry = totals.get(stamp);
    if (!entry || entry.plans <= 0) continue;
    if (stamp === currentStamp && entry.paidPlans >= entry.plans) continue;
    months.push({ stamp, total: entry.total, plans: entry.plans, paidPlans: entry.paidPlans });
  }
  return months;
}

function renderCalendar() {
  if (!calendarList) return;
  if (calendarMonthDetail && calendarMonthDetail.parentElement === calendarList) {
    calendarList.after(calendarMonthDetail);
  }
  const months = calendarMonths();
  const currentStamp = currentMonthStamp();
  if (selectedCalendarStamp !== null && !months.some((month) => month.stamp === selectedCalendarStamp)) {
    selectedCalendarStamp = null;
  }
  calendarList.innerHTML = months.length
    ? months.map((month) => `
      <button type="button" class="item calendar-item${month.stamp === currentStamp ? " current" : ""}${month.stamp === selectedCalendarStamp ? " selected" : ""}" data-stamp="${month.stamp}" aria-expanded="${month.stamp === selectedCalendarStamp ? "true" : "false"}">
        <header>
          <h3>${escapeHtml(formatMonthStamp(month.stamp))}</h3>
          <strong>${money(month.total)}</strong>
        </header>
        <p class="meta">${month.plans} ${month.plans === 1 ? "plan" : "plans"} · ${month.paidPlans} paid</p>
      </button>
    `).join("")
    : `<p class="empty">No installment months.</p>`;
  renderCalendarMonthDetail();
  const selected = selectedCalendarStamp === null
    ? null
    : calendarList.querySelector(`[data-stamp="${selectedCalendarStamp}"]`);
  if (selected && calendarMonthDetail) {
    selected.after(calendarMonthDetail);
    calendarMonthDetail.hidden = false;
  } else if (calendarMonthDetail) {
    calendarMonthDetail.hidden = true;
  }
}

function renderCalendarMonthDetail() {
  if (!calendarMonthDetail) return;
  if (selectedCalendarStamp === null) {
    calendarMonthDetail.innerHTML = "";
    return;
  }
  const items = expensesForMonth(selectedCalendarStamp);
  const groups = collectionsForMonth(selectedCalendarStamp);
  calendarMonthDetail.innerHTML = `
    <h2>${escapeHtml(formatMonthStamp(selectedCalendarStamp))}</h2>
    <p class="meta">Every unpaid expense and جمعية tied to this month.</p>
    ${items.map(({ expense, entry }) => `
        <article class="item">
          <header>
            ${personNameMarkup(expense)}
            <strong>${money(entry.amount)}</strong>
          </header>
          ${expense.description ? `<p class="description">${escapeHtml(expense.description)}</p>` : ""}
          <p class="meta">Monthly ${money(entry.amount)} · Remaining ${money(expenseRemaining(expense))}</p>
        </article>
      `).join("")}
    ${groups.map((collection) => collectionGroupCard(collection)).join("")}
    ${items.length || groups.length ? "" : `<p class="empty">No expenses or جمعيات for this month.</p>`}
  `;
}

function collectionIsIncomplete(collection) {
  return !String(collection.lastMonth || "").trim() || !(Number(collection.monthly) > 0);
}

async function removePaidOffItems() {
  const paidCollections = state.collections.filter((collection) => remainingMonths(collection) <= 0 && !collectionIsIncomplete(collection));
  if (!paidCollections.length) return;
  state.collections = state.collections.filter((collection) => remainingMonths(collection) > 0 || collectionIsIncomplete(collection));
  render();
  for (const collection of paidCollections) await removeCollection(collection.id);
}

function currentUsername() {
  return String((currentUser && currentUser.username) || sessionStorage.getItem(SESSION_NAME_KEY) || "").trim().toLowerCase();
}

function isAbdoUser() {
  return currentUsername() === "abdo";
}

function tricountData() {
  return window.MONEY_SYSTEM_TRICOUNT || { categories: [], transactions: [] };
}

function tashteebTricountData() {
  return window.MONEY_SYSTEM_TRICOUNT_TASHTEEB || { categories: [], transactions: [] };
}

function tricountCategoryOwed(categoryId) {
  return tricountData().transactions
    .filter((item) => item.category === categoryId)
    .reduce((sum, item) => {
      const amount = Number(item.amount) || 0;
      if (item.paidBy === "Walid") return sum + amount;
      if (item.paidBy === "Abdelrahman") return sum - amount;
      return sum;
    }, 0);
}

function tricountCategoryBreakdown(categoryId) {
  const items = tricountData().transactions.filter((item) => item.category === categoryId);
  const paidByWalid = items
    .filter((item) => item.paidBy === "Walid")
    .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  const paidByAbdelrahman = items
    .filter((item) => item.paidBy === "Abdelrahman")
    .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
  return {
    items,
    paidByWalid,
    paidByAbdelrahman,
    remaining: tricountCategoryOwed(categoryId),
  };
}

function tricountOwesLine(amount) {
  if (amount > 0) return `Abdelrahman owes Walid ${money(amount)}`;
  if (amount < 0) return `Walid owes Abdelrahman ${money(Math.abs(amount))}`;
  return "Settled · nobody owes anything";
}

function updateTricountTab() {
  const tab = document.getElementById("tricount-tab");
  const panel = document.getElementById("tricount");
  const show = isAbdoUser();
  if (tab) tab.hidden = !show;
  if (!show && tab && tab.classList.contains("active")) {
    tab.classList.remove("active");
    document.querySelector('.tab[data-tab="expenses"]')?.classList.add("active");
    document.getElementById("expenses")?.classList.remove("hidden");
    document.getElementById("calendar")?.classList.add("hidden");
    document.getElementById("collections")?.classList.add("hidden");
    panel?.classList.add("hidden");
  }
}

function renderTricount() {
  const summary = document.getElementById("tricount-summary");
  const categories = document.getElementById("tricount-categories");
  if (!summary || !categories) return;
  if (!isAbdoUser()) {
    summary.innerHTML = "";
    categories.innerHTML = "";
    renderTashteebTricount();
    return;
  }
  const data = tricountData();
  const totals = data.categories.map((category) => ({
    ...category,
    ...tricountCategoryBreakdown(category.id),
  }));
  const totalOwed = totals.reduce((sum, category) => sum + category.remaining, 0);
  summary.innerHTML = `
    <article class="tricount-total">
      <p class="label">Total remaining</p>
      <p class="tricount-amount">${money(Math.abs(totalOwed))}</p>
      <p class="tricount-owes">${escapeHtml(tricountOwesLine(totalOwed))}</p>
      <div class="tricount-split">
        ${totals.map((category) => `
          <div>
            <span>${escapeHtml(category.name)}</span>
            <strong>${money(Math.abs(category.remaining))}</strong>
          </div>
        `).join("")}
      </div>
    </article>
  `;
  categories.innerHTML = totals.map((category) => `
    <article class="tricount-category">
      <header>
        <div>
          <p class="label">${escapeHtml(category.name)}</p>
          <h3>Remaining</h3>
        </div>
        <strong class="tricount-remaining">${money(Math.abs(category.remaining))}</strong>
      </header>
      <p class="tricount-owes">${escapeHtml(tricountOwesLine(category.remaining))}</p>
      <dl class="tricount-breakdown">
        <div>
          <dt>Paid by Walid</dt>
          <dd>${money(category.paidByWalid)}</dd>
        </div>
        <div>
          <dt>Paid back by Abdelrahman</dt>
          <dd>${money(category.paidByAbdelrahman)}</dd>
        </div>
      </dl>
      <p class="tricount-history-label">Activity</p>
      <div class="list">
        ${category.items.map((item) => `
          <div class="tricount-tx ${item.type === "transfer" ? "is-transfer" : "is-expense"}">
            <div>
              <strong>${escapeHtml(item.description)}</strong>
              <p class="meta">${escapeHtml(item.date)} · ${item.type === "transfer" ? "Paid back" : "Expense"} · ${escapeHtml(item.paidBy)}</p>
            </div>
            <strong>${item.type === "transfer" ? "−" : "+"}${money(item.amount)}</strong>
          </div>
        `).join("")}
      </div>
    </article>
  `).join("");
  renderTashteebTricount();
}

function renderTashteebTricount() {
  const summary = document.getElementById("tricount-tashteeb-summary");
  const categories = document.getElementById("tricount-tashteeb-categories");
  if (!summary || !categories) return;
  if (!isAbdoUser()) {
    summary.innerHTML = "";
    categories.innerHTML = "";
    return;
  }
  const data = tashteebTricountData();
  const totals = data.categories.map((category) => {
    const items = data.transactions.filter((item) => item.category === category.id);
    const paid = items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
    return { ...category, items, paid };
  });
  const totalPaid = totals.reduce((sum, category) => sum + category.paid, 0);
  summary.innerHTML = `
    <article class="tricount-total">
      <p class="label">Total paid</p>
      <p class="tricount-amount">${money(totalPaid)}</p>
      <p class="tricount-owes">You paid ${money(totalPaid)} on this Tashteeb sheet.</p>
      <div class="tricount-split">
        ${totals.map((category) => `
          <div>
            <span>${escapeHtml(category.name)}</span>
            <strong>${money(category.paid)}</strong>
          </div>
        `).join("")}
      </div>
    </article>
  `;
  categories.innerHTML = totals.map((category) => `
    <article class="tricount-category tashteeb-card">
      <header>
        <div>
          <p class="label">${escapeHtml(category.name)}</p>
          <h3>Paid</h3>
        </div>
        <strong class="tricount-remaining">${money(category.paid)}</strong>
      </header>
      <p class="tricount-owes">You paid ${money(category.paid)} for ${escapeHtml(category.name)}.</p>
      <p class="tricount-history-label">Activity</p>
      <div class="list">
        ${category.items.map((item) => `
          <div class="tricount-tx is-expense">
            <div>
              <strong>${escapeHtml(item.description)}</strong>
              <p class="meta">${escapeHtml(item.date)} · Expense · ${escapeHtml(item.paidBy)}</p>
            </div>
            <strong>${money(item.amount)}</strong>
          </div>
        `).join("")}
      </div>
    </article>
  `).join("");
}

function render() {
  const dueItems = state.expenses.filter((expense) => expenseDue(expense) > 0);
  const monthly = dueItems.reduce((sum, expense) => sum + expenseDue(expense), 0);
  monthlyTotal.textContent = summaryAmount(monthly);
  monthlyNote.textContent = dueItems.length
    ? `${dueItems.length} ${dueItems.length === 1 ? "person" : "people"} this month`
    : "No expenses due";

  const openExpenses = state.expenses.filter((expense) => expenseRemaining(expense) > 0);
  const expensesRemainingTotal = openExpenses.reduce(
    (sum, expense) => sum + expenseRemaining(expense),
    0,
  );
  expensesLeft.textContent = summaryAmount(expensesRemainingTotal);
  expensesNote.textContent = openExpenses.length
    ? `${openExpenses.length} ${openExpenses.length === 1 ? "expense" : "expenses"} still open`
    : "No open expenses";

  const openCollections = state.collections.filter((item) => remainingMonths(item) > 0);
  const left = openCollections.reduce(
    (sum, item) => sum + collectionRemainingAmount(item),
    0,
  );
  collectionsLeft.textContent = summaryAmount(left);
  collectionsNote.textContent = openCollections.length
    ? `${openCollections.length} الجمعيات still open`
    : "No open الجمعيات";

  const visibleExpenses = state.expenses.filter((expense) => !expenseHiddenFromList(expense));
  expenseList.innerHTML = visibleExpenses.length
    ? visibleExpenses.map(expenseCard).join("")
    : `<p class="empty">No expenses due this month.</p>`;

  collectionList.innerHTML = state.collections.length
    ? state.collections.map(collectionCard).join("")
    : `<p class="empty">Add one of the الجمعيات to see remaining months and amount left.</p>`;

  if (collectionDueList) {
    const dueCollections = collectionsDueThisMonth();
    collectionDueList.innerHTML = dueCollections.length
      ? dueCollections.map(collectionDueCard).join("")
      : `<p class="empty">لا توجد جمعيات ديو الشهر ده.</p>`;
  }

  updateTricountTab();
  renderTricount();
  renderCalendar();
}

function personNameClass(person) {
  const name = String(person || "").trim().toLowerCase();
  if (name === "seven") return "seven-name";
  if (name === "suhoola") return "suhoola-name";
  return "";
}

function personNameMarkup(expense) {
  const className = personNameClass(expense.person);
  return `<h3${className ? ` class="${className}"` : ""}>${escapeHtml(expense.person)}${isValueExpense(expense) ? ` <span class="value-tag">VALU</span>` : ""}</h3>`;
}

function isValueExpense(expense) {
  const text = `${expense.person || ""} ${expense.description || ""}`;
  return [
    "1908266703836",
    "1908266702451",
    "1011267536763971",
    "1410267250871590",
    "0808266668645",
    "0807266556422",
    "2311267719729232",
    "2112268052834875",
  ].some((id) => text.includes(id));
}

function expenseCard(expense) {
  const remaining = expenseRemaining(expense);
  const due = expenseDue(expense);
  return `
    <article class="item">
      <header>
        ${personNameMarkup(expense)}
        <strong>${money(due)}</strong>
      </header>
      ${expense.description ? `<p class="description">${escapeHtml(expense.description)}</p>` : ""}
      <p class="meta">Monthly ${money(due || expense.monthly)} · Total Amount to be Paid ${money(expense.cap)} · Paid ${money(expense.paid)} · Remaining ${money(remaining)} · ${expenseRemainingMonths(expense)} ${expenseRemainingMonths(expense) === 1 ? "month" : "months"} left · Last payment ${money(expense.lastPayment || 0)}</p>
      <div class="actions">
        <button type="button" data-action="pay" data-id="${expense.id}" ${due ? "" : "disabled"}>mark as paid</button>
        <button type="button" class="ghost danger" data-action="delete" data-id="${expense.id}">Delete</button>
      </div>
    </article>
  `;
}

function collectionGroupCard(collection, actions = "") {
  const monthsLeft = remainingMonths(collection);
  const actionButtons = actions === "manage"
    ? `
      <div class="actions">
        <button type="button" class="edit-btn" data-action="edit" data-id="${collection.id}">Edit</button>
        <button type="button" class="delete-btn" data-action="delete" data-id="${collection.id}">Delete</button>
      </div>`
    : actions === "pay"
      ? `
      <div class="actions">
        <button type="button" data-action="pay" data-id="${collection.id}" ${monthsLeft ? "" : "disabled"}>mark as paid</button>
      </div>`
      : "";
  return `
    <article class="item group-item">
      <header>
        <h3>${escapeHtml(collection.name)}</h3>
        <span class="group-tag">جمعية</span>
      </header>
      <dl class="group-facts">
        <div>
          <dt>Monthly payment</dt>
          <dd>${money(collection.monthly)} / شهر</dd>
        </div>
        <div>
          <dt>Remaining months</dt>
          <dd>${monthsLeft} ${monthsLeft === 1 ? "month" : "months"}</dd>
        </div>
        <div>
          <dt>Total remaining</dt>
          <dd>${money(collectionRemainingAmount(collection))}</dd>
        </div>
        <div>
          <dt>Last month · آخر شهر</dt>
          <dd>${escapeHtml(formatLastMonth(collection.lastMonth) || "—")}</dd>
        </div>
      </dl>
      ${actionButtons}
    </article>
  `;
}

function collectionCard(collection) {
  return collectionGroupCard(collection, "manage");
}

function collectionDueCard(collection) {
  return collectionGroupCard(collection, "pay");
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function ensureFirebase() {
  if (db) return true;
  if (!firebaseConfigured() || !window.firebase) return false;
  firebase.initializeApp(window.MONEY_SYSTEM_FIREBASE);
  db = firebase.firestore();
  try {
    await db.enablePersistence();
  } catch (error) {
    console.warn("Offline cache unavailable", error);
  }
  cloudReady = true;
  return true;
}

async function findUser(username, password) {
  if (!(await ensureFirebase())) return null;
  const normalizedUsername = String(username || "").trim().toLowerCase();
  const snap = await usersRef().where("username", "==", normalizedUsername).limit(1).get();
  if (snap.empty) return null;
  const doc = snap.docs[0];
  const data = doc.data() || {};
  if (String(data.password || "") !== String(password || "")) return null;
  return {
    id: String(data.id || doc.id),
    username: String(data.username || normalizedUsername),
  };
}

async function restoreSessionUser() {
  const userId = String(sessionStorage.getItem(SESSION_KEY) || "").trim();
  if (!userId || !(await ensureFirebase())) return null;
  const doc = await usersRef().doc(userId).get();
  if (!doc.exists) return null;
  const data = doc.data() || {};
  return {
    id: String(data.id || doc.id),
    username: String(data.username || sessionStorage.getItem(SESSION_NAME_KEY) || ""),
  };
}

function showApp() {
  document.getElementById("login-screen").hidden = true;
  document.getElementById("app-shell").hidden = false;
  document.getElementById("signed-in-email").textContent = (currentUser && currentUser.username) || sessionStorage.getItem(SESSION_NAME_KEY) || "";
  updateTricountTab();
  state.expenses = [];
  state.collections = [];
  expensesReady = false;
  collectionsReady = false;
  expensesBackfilled = false;
  render();
  setStatus("Loading from Firebase…");
  startCloud();
}

function showLogin() {
  stopCloudListeners();
  currentUser = null;
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SESSION_NAME_KEY);
  document.getElementById("signed-in-email").textContent = "";
  setUsersOverlay(false);
  document.getElementById("app-shell").hidden = true;
  document.getElementById("login-screen").hidden = false;
  document.getElementById("login-form").reset();
  document.getElementById("login-error").hidden = true;
}

document.getElementById("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const username = form.username.value;
  const password = form.password.value;
  const user = await findUser(username, password);
  if (!user) {
    document.getElementById("login-error").hidden = false;
    return;
  }
  currentUser = user;
  sessionStorage.setItem(SESSION_KEY, user.id);
  sessionStorage.setItem(SESSION_NAME_KEY, user.username);
  showApp();
});

const usersOverlay = document.getElementById("users-overlay");

function setUsersOverlay(open) {
  if (!usersOverlay) return;
  usersOverlay.hidden = !open;
  usersOverlay.classList.toggle("hidden", !open);
}

document.getElementById("sign-out").addEventListener("click", () => {
  setUsersOverlay(false);
  showLogin();
});

document.getElementById("refresh-page").addEventListener("click", () => {
  window.location.reload();
});

document.getElementById("users-button").addEventListener("click", () => {
  setUsersOverlay(true);
});

document.getElementById("users-close").addEventListener("click", () => {
  setUsersOverlay(false);
});

usersOverlay.addEventListener("click", (event) => {
  if (event.target === usersOverlay) setUsersOverlay(false);
});

restoreSessionUser().then((user) => {
  if (user) {
    currentUser = user;
    sessionStorage.setItem(SESSION_NAME_KEY, user.username);
    showApp();
    return;
  }
  showLogin();
}).catch((error) => {
  console.warn(error);
  showLogin();
});
