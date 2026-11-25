// The Academy's Resources: links to read more about water, treatment, standards and the industry (the owner, 13 Oct
// 2026). The company links are the suppliers and industry sites the owner sent on 11 Oct 2026; the official ones were
// confirmed on 13 Oct 2026. Titles say what's there (from the page's own title); notes are kept to official bodies, so
// nothing is said about a page that hasn't been read. Each link is tagged, so a supplier's blog isn't taken for a
// standard. Checked by academy/server/test/resources.test.ts (https only, no duplicates, no prices, no health claims).

export type ResourceKind = "official" | "reference" | "company" | "puriflow";
export type ResourceCategory = "water" | "borehole" | "softening" | "ro" | "standards" | "sector" | "training" | "law" | "puriflow";
export type Resource = { id: string; title: string; source: string; url: string; kind: ResourceKind; categories: ResourceCategory[]; note?: string };

export const RESOURCE_CATEGORIES: { id: ResourceCategory; label: string }[] = [
  { id: "water", label: "Water and purification" },
  { id: "borehole", label: "Borehole water" },
  { id: "softening", label: "Softening" },
  { id: "ro", label: "RO systems" },
  { id: "standards", label: "Standards and certification" },
  { id: "sector", label: "SA water sector" },
  { id: "training", label: "Training and careers" },
  { id: "law", label: "Work and the law" },
  { id: "puriflow", label: "Puriflow" },
];

export const KIND_LABELS: Record<ResourceKind, string> = { official: "Official", reference: "Reference", company: "Company", puriflow: "Puriflow" };

export const RESOURCES: Resource[] = [
  // ---- Water and purification
  { id: "britannica-purification", title: "Water purification", source: "Encyclopaedia Britannica", url: "https://www.britannica.com/topic/water-purification", kind: "reference", categories: ["water"] },
  { id: "cdc-home-treatment", title: "About home water treatment systems", source: "CDC (United States)", url: "https://www.cdc.gov/drinking-water/about/about-home-water-treatment-systems.html", kind: "reference", categories: ["water"] },
  { id: "atlas-purification-methods", title: "Water purification methods", source: "Atlas Scientific", url: "https://atlas-scientific.com/blog/water-purification-methods/", kind: "company", categories: ["water"] },
  { id: "apec-filtration-methods", title: "Water filtration methods", source: "APEC Water", url: "https://www.apecwater.com/blogs/water-health/quality-water-filtration-method", kind: "company", categories: ["water"] },
  { id: "aaa-modern-purification", title: "Modern water purification techniques and products", source: "AAA Water", url: "https://aaawater.org/everything-you-need-to-know-about-modern-water-purification-techniques-and-products/", kind: "company", categories: ["water"] },
  { id: "ecotech-filtration", title: "Water purification methods: filtration", source: "Ecotech Africa", url: "https://ecotechafrica.co.za/water-purification-methods-filtration/", kind: "company", categories: ["water"] },
  { id: "ionexchange-filtration-types", title: "Types of filtration in water treatment", source: "Ion Exchange South Africa", url: "https://za.ionexchangeglobal.com/types-of-filtration-in-water-treatment/", kind: "company", categories: ["water"] },
  { id: "rowater-equipment", title: "Water filtration equipment", source: "RO Water", url: "https://rowater.co.za/everything-you-need-to-know-about-water-filtration-equipment/", kind: "company", categories: ["water", "ro"] },
  { id: "h2oguru-purification", title: "Water purification", source: "H2O Guru", url: "https://h2oguru.co.za/water-purification/", kind: "company", categories: ["water"] },
  { id: "hidroverse-purification", title: "Purification services", source: "Hidroverse", url: "https://hidroverse.co.za/services/purification", kind: "company", categories: ["water"] },
  { id: "selectra-purification", title: "Water purification and reuse", source: "Selectra", url: "https://www.selectra.co.za/water-purification-reuse/", kind: "company", categories: ["water"] },
  { id: "sonogroup-water", title: "Water", source: "Sono Group", url: "https://www.sonogroup.co.za/water.html", kind: "company", categories: ["water"] },
  { id: "justpump-filtration", title: "Water filtration", source: "Just Pump Water", url: "https://justpumpwater.co.za/water-filtration/", kind: "company", categories: ["water", "borehole"] },
  { id: "esp-filtration-systems", title: "Water filtration systems", source: "ESP Water Products", url: "https://espwaterproducts.com/pages/water-filtration-systems", kind: "company", categories: ["water"] },
  { id: "nimbus-water", title: "Nimbus Water", source: "Nimbus Water", url: "https://nimbuswater.co.za/", kind: "company", categories: ["water"] },

  // ---- Borehole water
  { id: "watersolar-home-borehole", title: "Home borehole water filtration systems in South Africa", source: "The Water Solar Company", url: "https://www.thewatersolarcompany.co.za/post/home-borehole-water-filtration-systems-in-south-africa-the-water-solar-company", kind: "company", categories: ["borehole"] },
  { id: "watersolar-borehole-filtration", title: "Borehole water filtration", source: "The Water Solar Company", url: "https://www.thewatersolarcompany.co.za/borehole-water-filtration", kind: "company", categories: ["borehole"] },
  { id: "saltech-brackish", title: "Purifying brackish borehole water", source: "Saltech", url: "https://www.saltech.co.za/purifying-brackish-borehole-water/", kind: "company", categories: ["borehole", "ro"] },
  { id: "biozone-borehole", title: "Borehole water treatment", source: "Biozone", url: "https://www.biozone.co.za/borehole-water-treatment-3/", kind: "company", categories: ["borehole"] },
  { id: "filtershop-iron", title: "Iron removal", source: "Filter Shop", url: "https://www.filtershop.co.za/iron-removal", kind: "company", categories: ["borehole"] },
  { id: "dmi65", title: "DMI-65 filter media", source: "DMI-65", url: "https://dmi65.com/", kind: "company", categories: ["borehole"] },
  { id: "dmi65-how", title: "How DMI-65 works", source: "DMI-65", url: "https://dmi65.com/technical/how-dmi-65-works/", kind: "company", categories: ["borehole"] },

  // ---- Softening
  { id: "ionexchange-softener-resin", title: "How water softener resin works", source: "Ion Exchange", url: "https://ionexchangeglobal.com/how-water-softener-resin-powers-eco-friendly-softening/", kind: "company", categories: ["softening"] },
  { id: "exchangeresins-regeneration", title: "Ion exchange resin regeneration guide", source: "Exchange Resins", url: "https://www.exchangeresins.com/ion-exchange-resin-regeneration-guide.html", kind: "company", categories: ["softening"] },
  { id: "hanumanta-regeneration", title: "How to regenerate ion exchange resin", source: "Hanumanta Water Tech", url: "https://hanumantawatertech.com/how-to-regenerate-ion-exchange-resin-7-step/", kind: "company", categories: ["softening"] },

  // ---- RO systems
  { id: "ansi-nsf-58", title: "NSF/ANSI 58: reverse osmosis for drinking water", source: "American National Standards Institute", url: "https://blog.ansi.org/ansi/nsf-ansi-58-2022-reverse-osmosis-for-drinking-water/", kind: "reference", categories: ["ro", "standards"], note: "The standard RO systems are certified to" },
  { id: "snowate-antiscalant", title: "RO antiscalant dosage calculation", source: "Snowate", url: "https://www.snowate.com/parts/water-treatment-chemicals/supports/ro-antiscalant-dosage-calculation.html", kind: "company", categories: ["ro"] },
  { id: "roagua-antiscalant", title: "Calculating the dose of RO antiscalant", source: "ROAGUA", url: "https://www.roagua.com/news/how-to-calculate-the-dosing-amount-of-ro-antiscalants-chemical/", kind: "company", categories: ["ro"] },
  // installing an under-sink RO system: the manufacturers' guides and videos the owner sent on 17 Oct 2026 (TEC 202)
  { id: "watts-ro-manual", title: "Installation, operation and maintenance manual: 4-stage reverse osmosis systems", source: "Watts", url: "https://dam.watts.com/AssetLink/642230.pdf", kind: "company", categories: ["ro"] },
  { id: "nuaqua-install", title: "Reverse osmosis system installation guides", source: "NU Aqua Systems", url: "https://nuaquasystems.com/pages/install-guide", kind: "company", categories: ["ro"] },
  { id: "ispring-ro-manual", title: "Reverse osmosis water filtration systems: installation instructions", source: "iSpring", url: "https://os.123filter.com/catalog/kb/RCC7usermanual2016-06-06.pdf", kind: "company", categories: ["ro"] },
  { id: "express-water-ro-manual", title: "RO5DX installation manual", source: "Express Water (on ManualsLib)", url: "https://www.manualslib.com/manual/2908561/Express-Water-Ro5dx.html", kind: "company", categories: ["ro"] },
  { id: "midea-filter-install", title: "Water filter installation guide", source: "Midea South Africa", url: "https://retail.mideasouthafrica.com/wp-content/uploads/2018/08/Water-filter-installation-guide.pdf", kind: "company", categories: ["ro"] },
  { id: "esp-ro-install", title: "DIY reverse osmosis system installation instructions", source: "ESP Water Products", url: "https://espwaterproducts.com/pages/reverse-osmosis-installation-guide", kind: "company", categories: ["ro"] },
  { id: "springwell-ro-install", title: "Reverse osmosis system installation", source: "SpringWell", url: "https://www.springwellwater.com/how-to-install-a-reverse-osmosis-system-diy-guide/", kind: "company", categories: ["ro"] },
  { id: "fws-ro-install", title: "How to install a reverse osmosis system", source: "Fresh Water Systems", url: "https://www.freshwatersystems.com/blogs/blog/how-to-install-a-reverse-osmosis-system", kind: "company", categories: ["ro"] },
  { id: "fws-ro-troubleshooting", title: "How to troubleshoot your reverse osmosis system", source: "Fresh Water Systems", url: "https://www.freshwatersystems.com/blogs/blog/troubleshooting-for-reverse-osmosis-systems", kind: "company", categories: ["ro"] },
  { id: "uswater-ro-install", title: "How to install an under-sink reverse osmosis system", source: "US Water Systems", url: "https://uswatersystems.com/blogs/blog/diy-how-to-install-an-undersink-reverse-osmosis-system", kind: "company", categories: ["ro"] },
  { id: "video-ro-install-1", title: "Video: installing an RO system", source: "YouTube", url: "https://share.google/2xFtBT0oNqfMFE8sm", kind: "company", categories: ["ro"] },
  { id: "video-ro-install-2", title: "Video: installing an RO system", source: "US Water Systems, on YouTube", url: "https://share.google/3Fj5klqI9WVAihK89", kind: "company", categories: ["ro"] },

  // ---- Standards and certification
  { id: "who-gdwq", title: "Guidelines for drinking-water quality", source: "World Health Organization", url: "https://www.who.int/publications/i/item/9789240045064", kind: "official", categories: ["standards"], note: "The international reference, 4th edition with addenda" },
  { id: "sabs-sans-241", title: "SANS 241: drinking water", source: "South African Bureau of Standards", url: "https://www.sabs.co.za/", kind: "official", categories: ["standards"], note: "South Africa's drinking-water standard is sold here" },
  { id: "nsf-listings", title: "NSF certified water filters and treatment units", source: "NSF", url: "https://info.nsf.org/Certified/DWTU/", kind: "official", categories: ["standards", "ro"], note: "Look up whether a product is certified, and to which standard" },
  { id: "nsf", title: "NSF", source: "NSF", url: "https://www.nsf.org/", kind: "official", categories: ["standards"], note: "Certifies water treatment products (NSF/ANSI 42, 53, 58, 401)" },
  { id: "wqa-gold-seal", title: "WQA Gold Seal certified products", source: "Water Quality Association", url: "https://www.wqa.org/Find-Products", kind: "official", categories: ["standards"], note: "Another certification mark; check which body issued a claim" },
  { id: "blue-drop", title: "Blue Drop report on municipal drinking water", source: "Department of Water and Sanitation", url: "https://www.gov.za/news/media-statements/water-and-sanitation-releases-2023-full-blue-drop-report-05-dec-2023", kind: "official", categories: ["standards", "sector"], note: "How each municipality's tap water scored" },

  // ---- South Africa's water sector
  { id: "dws", title: "Department of Water and Sanitation", source: "Department of Water and Sanitation", url: "https://www.dws.gov.za/", kind: "official", categories: ["sector"] },
  { id: "wrc", title: "Water Research Commission", source: "Water Research Commission", url: "https://www.wrc.org.za/", kind: "official", categories: ["sector"], note: "South Africa's water research body and library" },
  { id: "rand-water", title: "Rand Water", source: "Rand Water", url: "https://www.randwater.co.za/", kind: "official", categories: ["sector"], note: "Gauteng's bulk water supplier" },
  { id: "johannesburg-water", title: "Johannesburg Water", source: "Johannesburg Water", url: "https://www.johannesburgwater.co.za/", kind: "official", categories: ["sector"], note: "Publishes Johannesburg's monthly water quality results" },
  { id: "wisa", title: "Water Institute of Southern Africa (WISA)", source: "WISA", url: "https://wisa.org.za/", kind: "official", categories: ["sector", "training"], note: "The professional body for water professionals" },

  // ---- Training and careers
  { id: "besttraining-webinar", title: "Drinking water supply training webinar", source: "Best Training", url: "https://besttraining.co.za/drinking-water-supply-training-webinar/", kind: "company", categories: ["training"] },
  { id: "ewseta", title: "Energy and Water SETA (EWSETA)", source: "EWSETA", url: "https://www.ewseta.org.za/", kind: "official", categories: ["training"], note: "Skills development and learnerships for the water sector" },

  // ---- Work and the law
  { id: "ncc-cpa", title: "Consumer Protection Act", source: "National Consumer Commission", url: "https://thencc.org.za/", kind: "official", categories: ["law"], note: "Customers' rights, and what we may and may not say" },
  { id: "inforegulator-popia", title: "Protection of Personal Information Act (POPIA)", source: "Information Regulator", url: "https://inforegulator.org.za/", kind: "official", categories: ["law"], note: "How customers' and colleagues' personal information is protected" },
  { id: "labour-ohs", title: "Health and safety at work", source: "Department of Employment and Labour", url: "https://www.labour.gov.za/", kind: "official", categories: ["law"], note: "The Occupational Health and Safety Act" },

  // ---- Puriflow
  { id: "puriflow-website", title: "Puriflow website", source: "Puriflow", url: "https://puriflow.co.za/", kind: "puriflow", categories: ["puriflow"] },
  { id: "puriflow-water-coolers", title: "Water coolers", source: "Puriflow", url: "https://puriflow.co.za/water-coolers/", kind: "puriflow", categories: ["puriflow"] },
  { id: "puriflow-rent-to-own", title: "Rent to own", source: "Puriflow", url: "https://puriflow.co.za/rent-to-own/", kind: "puriflow", categories: ["puriflow"] },
  { id: "puriflow-borehole", title: "Borehole water solutions", source: "Puriflow", url: "https://puriflow.co.za/borehole-water-solutions/", kind: "puriflow", categories: ["puriflow", "borehole"] },
];

export const resourceById = (id: string) => RESOURCES.find((r) => r.id === id) ?? null;
