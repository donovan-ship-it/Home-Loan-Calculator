class HomeLoanCalculator {
  constructor(form, summaryTarget, resultsTarget) {
    this.form = form;
    this.summaryTarget = summaryTarget;
    this.resultsTarget = resultsTarget;
  }

  init() {
    if (!this.form) {
      return;
    }

    this.form.addEventListener("submit", (event) => {
      event.preventDefault();
      this.render();
    });

    this.form.addEventListener("reset", () => {
      window.setTimeout(() => this.render(), 0);
    });

    this.render();
  }

  render() {
    const input = readFormValues(this.form);
    const profile = calculateLoanProfile(input);

    this.summaryTarget.innerHTML = renderSummary(profile);
    this.resultsTarget.innerHTML = profile.loanOptions.map(renderLoanCard).join("");
  }
}

const FHA_LIMIT = 524225;
const CONVENTIONAL_LIMIT = 766550;

const LOAN_PROGRAMS = {
  fha: {
    name: "FHA Loan",
    rate: 0.065,
    maxHousingRatio: 0.46,
    maxTotalDti: 0.56,
    creditScore: 500,
    maxLoanAmount: FHA_LIMIT,
    annualMortgageInsurance: 0.0055,
    upfrontMortgageInsurance: 0.0175
  },
  conventional: {
    name: "Conventional Loan",
    rate: 0.062,
    maxHousingRatio: 0.28,
    maxTotalDti: 0.45,
    creditScore: 660,
    minDownPayment: 0.05,
    maxLoanAmount: CONVENTIONAL_LIMIT,
    annualMortgageInsurance: 0.005
  }
};

function readFormValues(form) {
  const data = new FormData(form);
  return {
    creditScore: toNumber(data.get("creditScore")),
    residencyStatus: String(data.get("residencyStatus") || ""),
    incomeYearOne: toNumber(data.get("incomeYearOne")),
    incomeYearTwo: toNumber(data.get("incomeYearTwo")),
    currentMonthlyIncome: toNumber(data.get("currentMonthlyIncome")),
    payStubStatus: String(data.get("payStubStatus") || ""),
    monthlyDebts: toNumber(data.get("monthlyDebts")),
    homePrice: toNumber(data.get("homePrice")),
    downPayment: toNumber(data.get("downPayment")),
    propertyTaxRate: toNumber(data.get("propertyTaxRate")),
    homeInsurance: toNumber(data.get("homeInsurance"))
  };
}

function calculateLoanProfile(input) {
  const normalized = normalizeInput(input);
  const annualAverageIncome = (normalized.incomeYearOne + normalized.incomeYearTwo) / 2;
  const historicalMonthlyIncome = annualAverageIncome / 12;
  const qualifyingIncome = calculateQualifyingIncome(
    historicalMonthlyIncome,
    normalized.currentMonthlyIncome
  );
  const propertyTaxMonthly = (normalized.homePrice * (normalized.propertyTaxRate / 100)) / 12;
  const downPaymentPercent = normalized.homePrice > 0
    ? normalized.downPayment / normalized.homePrice
    : 0;

  const context = {
    ...normalized,
    annualAverageIncome,
    historicalMonthlyIncome,
    qualifyingIncome,
    propertyTaxMonthly,
    downPaymentPercent
  };

  return {
    input: context,
    loanOptions: [
      evaluateFhaLoan(context),
      evaluateConventionalLoan(context)
    ]
  };
}

function normalizeInput(input) {
  return {
    creditScore: clamp(toNumber(input.creditScore), 300, 850),
    residencyStatus: String(input.residencyStatus || "other"),
    incomeYearOne: Math.max(0, toNumber(input.incomeYearOne)),
    incomeYearTwo: Math.max(0, toNumber(input.incomeYearTwo)),
    currentMonthlyIncome: Math.max(0, toNumber(input.currentMonthlyIncome)),
    payStubStatus: String(input.payStubStatus || "missing"),
    monthlyDebts: Math.max(0, toNumber(input.monthlyDebts)),
    homePrice: Math.max(0, toNumber(input.homePrice)),
    downPayment: Math.max(0, toNumber(input.downPayment)),
    propertyTaxRate: Math.max(0, toNumber(input.propertyTaxRate)),
    homeInsurance: Math.max(0, toNumber(input.homeInsurance))
  };
}

function calculateQualifyingIncome(historicalMonthlyIncome, currentMonthlyIncome) {
  if (historicalMonthlyIncome <= 0) {
    return currentMonthlyIncome;
  }

  if (currentMonthlyIncome <= 0) {
    return historicalMonthlyIncome;
  }

  return Math.min(historicalMonthlyIncome, currentMonthlyIncome);
}

function evaluateFhaLoan(context) {
  const program = LOAN_PROGRAMS.fha;
  const baseLoanAmount = Math.max(0, context.homePrice - context.downPayment);
  const financedLoanAmount = baseLoanAmount * (1 + program.upfrontMortgageInsurance);
  const principalInterest = monthlyPayment(financedLoanAmount, program.rate, 30);
  const monthlyMortgageInsurance = financedLoanAmount * program.annualMortgageInsurance / 12;
  const monthlyPaymentEstimate = principalInterest + monthlyMortgageInsurance
    + context.propertyTaxMonthly + context.homeInsurance;
  const minDownPaymentPercent = context.creditScore >= 580 ? 0.035 : 0.10;

  const result = buildLoanResult(program, context, {
    baseLoanAmount,
    financedLoanAmount,
    monthlyPaymentEstimate,
    monthlyMortgageInsurance,
    minDownPaymentPercent
  });

  if (!["citizen", "resident"].includes(context.residencyStatus)) {
    result.issues.push("FHA financing generally requires US citizenship or legal residency.");
  }

  if (context.creditScore < program.creditScore) {
    result.issues.push("FHA usually requires a credit score of at least 500.");
  }

  if (context.downPaymentPercent < minDownPaymentPercent) {
    result.issues.push(`Increase down payment to at least ${formatPercent(minDownPaymentPercent)} for FHA.`);
  }

  if (baseLoanAmount > program.maxLoanAmount) {
    result.issues.push(`Base loan amount is above the standard FHA limit of ${formatCurrency(program.maxLoanAmount)}.`);
  }

  finalizeLoanResult(result, context);
  return result;
}

function evaluateConventionalLoan(context) {
  const program = LOAN_PROGRAMS.conventional;
  const baseLoanAmount = Math.max(0, context.homePrice - context.downPayment);
  const principalInterest = monthlyPayment(baseLoanAmount, program.rate, 30);
  const monthlyMortgageInsurance = context.downPaymentPercent < 0.20
    ? baseLoanAmount * program.annualMortgageInsurance / 12
    : 0;
  const monthlyPaymentEstimate = principalInterest + monthlyMortgageInsurance
    + context.propertyTaxMonthly + context.homeInsurance;

  const result = buildLoanResult(program, context, {
    baseLoanAmount,
    financedLoanAmount: baseLoanAmount,
    monthlyPaymentEstimate,
    monthlyMortgageInsurance,
    minDownPaymentPercent: program.minDownPayment
  });

  if (context.creditScore < program.creditScore) {
    result.issues.push(`Conventional loans usually need a credit score of ${program.creditScore} or higher.`);
  }

  if (context.downPaymentPercent < program.minDownPayment) {
    result.issues.push(`Increase down payment to at least ${formatPercent(program.minDownPayment)} for conventional.`);
  }

  if (baseLoanAmount > program.maxLoanAmount) {
    result.issues.push(`Base loan amount is above the conforming limit of ${formatCurrency(program.maxLoanAmount)}.`);
  }

  finalizeLoanResult(result, context);
  return result;
}

function buildLoanResult(program, context, payment) {
  const housingRatio = context.qualifyingIncome > 0
    ? payment.monthlyPaymentEstimate / context.qualifyingIncome
    : Infinity;
  const totalDti = context.qualifyingIncome > 0
    ? (payment.monthlyPaymentEstimate + context.monthlyDebts) / context.qualifyingIncome
    : Infinity;

  const result = {
    name: program.name,
    rate: program.rate,
    monthlyPaymentEstimate: payment.monthlyPaymentEstimate,
    monthlyMortgageInsurance: payment.monthlyMortgageInsurance,
    baseLoanAmount: payment.baseLoanAmount,
    financedLoanAmount: payment.financedLoanAmount,
    minDownPaymentPercent: payment.minDownPaymentPercent,
    housingRatio,
    totalDti,
    maxHousingRatio: program.maxHousingRatio,
    maxTotalDti: program.maxTotalDti,
    issues: [],
    recommendations: []
  };

  if (context.qualifyingIncome <= 0) {
    result.issues.push("Add qualifying monthly income to calculate debt-to-income ratios.");
  }

  if (housingRatio > program.maxHousingRatio) {
    result.issues.push(`Housing ratio is above the ${formatPercent(program.maxHousingRatio)} guideline.`);
  }

  if (totalDti > program.maxTotalDti) {
    result.issues.push(`Total debt-to-income ratio is above the ${formatPercent(program.maxTotalDti)} guideline.`);
  }

  return result;
}

function finalizeLoanResult(result, context) {
  if (context.payStubStatus === "missing") {
    result.recommendations.push("Gather current month pay stubs before submitting a lender application.");
  } else if (context.payStubStatus === "partial") {
    result.recommendations.push("Collect the remaining current month pay stubs to support income verification.");
  }

  if (context.downPaymentPercent < result.minDownPaymentPercent) {
    const shortfall = context.homePrice * result.minDownPaymentPercent - context.downPayment;
    result.recommendations.push(`Save about ${formatCurrency(shortfall)} more for the minimum down payment.`);
  }

  if (result.housingRatio > result.maxHousingRatio || result.totalDti > result.maxTotalDti) {
    result.recommendations.push("Lower the home price, increase down payment, or reduce monthly debts to improve ratios.");
  }

  if (result.monthlyMortgageInsurance > 0 && result.name === "Conventional Loan") {
    result.recommendations.push("A 20% down payment may remove estimated conventional PMI.");
  }

  if (result.issues.length === 0) {
    result.status = "qualified";
    result.statusLabel = "Likely qualifies";
    result.recommendations.unshift("Confirm details with a licensed mortgage professional before making an offer.");
  } else if (context.creditScore >= 500 && context.qualifyingIncome > 0) {
    result.status = "needs-work";
    result.statusLabel = "Needs work";
  } else {
    result.status = "not-qualified";
    result.statusLabel = "Not qualified yet";
  }
}

function monthlyPayment(principal, annualRate, years) {
  if (principal <= 0) {
    return 0;
  }

  const numberOfPayments = years * 12;
  const monthlyRate = annualRate / 12;

  if (monthlyRate === 0) {
    return principal / numberOfPayments;
  }

  return principal * monthlyRate * (1 + monthlyRate) ** numberOfPayments
    / ((1 + monthlyRate) ** numberOfPayments - 1);
}

function renderSummary(profile) {
  const { input } = profile;
  const bestStatus = profile.loanOptions.some((option) => option.status === "qualified")
    ? "At least one option"
    : "Review needed";

  return [
    summaryCard("Qualifying income", formatCurrency(input.qualifyingIncome), "per month"),
    summaryCard("Down payment", formatPercent(input.downPaymentPercent), formatCurrency(input.downPayment)),
    summaryCard("Program match", bestStatus, "based on entered details")
  ].join("");
}

function renderLoanCard(option) {
  const issueItems = option.issues.length > 0
    ? option.issues
    : ["No major guideline issues found from the information entered."];
  const recommendations = option.recommendations.length > 0
    ? option.recommendations
    : ["Keep documentation ready for lender review."];

  return `
    <article class="loan-card ${option.status}">
      <div class="loan-card-header">
        <div>
          <p class="eyebrow">${formatPercent(option.rate)} estimated rate</p>
          <h3>${option.name}</h3>
        </div>
        <span class="status-pill">${option.statusLabel}</span>
      </div>
      <p class="payment">${formatCurrency(option.monthlyPaymentEstimate)} <span>/ month</span></p>
      <ul class="details-list">
        <li><span>Base loan amount</span><strong>${formatCurrency(option.baseLoanAmount)}</strong></li>
        <li><span>Mortgage insurance</span><strong>${formatCurrency(option.monthlyMortgageInsurance)} / month</strong></li>
        <li><span>Housing ratio</span><strong>${formatPercent(option.housingRatio)} / max ${formatPercent(option.maxHousingRatio)}</strong></li>
        <li><span>Total DTI</span><strong>${formatPercent(option.totalDti)} / max ${formatPercent(option.maxTotalDti)}</strong></li>
      </ul>
      <h4>Guideline notes</h4>
      <ul class="recommendations">${issueItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
      <h4>Next steps</h4>
      <ul class="recommendations">${recommendations.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
    </article>
  `;
}

function summaryCard(label, value, helper) {
  return `
    <article class="summary-card">
      <p class="summary-label">${label}</p>
      <p class="summary-value">${value}</p>
      <p>${helper}</p>
    </article>
  `;
}

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function formatCurrency(value) {
  if (!Number.isFinite(value)) {
    return "N/A";
  }

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0
  }).format(value);
}

function formatPercent(value) {
  if (!Number.isFinite(value)) {
    return "N/A";
  }

  return new Intl.NumberFormat("en-US", {
    style: "percent",
    minimumFractionDigits: value < 0.1 && value > 0 ? 1 : 0,
    maximumFractionDigits: 1
  }).format(value);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

if (typeof document !== "undefined") {
  const calculator = new HomeLoanCalculator(
    document.getElementById("loan-form"),
    document.getElementById("summary"),
    document.getElementById("results")
  );
  calculator.init();
}

if (typeof module !== "undefined") {
  module.exports = {
    HomeLoanCalculator,
    calculateLoanProfile,
    calculateQualifyingIncome,
    monthlyPayment
  };
}
