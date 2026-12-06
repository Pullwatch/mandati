// Georgian UI text for the shop cart. Template strings; a native speaker should proofread.
const T = (ka: string, en: string) => ({ ka, en });

export const CART = {
  oneTime: T("ერთჯერადი გადახდა", "One-time payment"),
  recurring: T("განმეორებადი გადახდა: ამ ვერსიაში მიუწვდომელია", "Recurring: not available in this version"),
  pickShop: T("აირჩიეთ მაღაზია", "Choose a store"),
  mock: T("სატესტო", "Mock"),
  open: T("ღიაა", "Open"),
  offline: T("კატალოგი მიუწვდომელია", "Catalog unavailable"),
  notAllowed: T("მანდატით დაუშვებელია", "Not allowed by your mandate"),
  loadingCatalog: T("კატალოგი იტვირთება", "Loading catalog"),
  products: T("პროდუქტები", "Products"),
  hiddenCount: T("დამალულია (მარაგში არ არის, მანდატს სცდება ან ტექსტით ზუსტად ვერ დაიწერება)", "hidden (out of stock, outside the mandate, or not expressible exactly in text)"),
  cart: T("კალათა", "Cart"),
  emptyCart: T("კალათა ცარიელია. აირჩიეთ პროდუქტი ზემოთ.", "Your cart is empty. Pick a product above."),
  total: T("ჯამი", "Total"),
  remaining: T("ბიუჯეტის ნაშთი", "Remaining budget"),
  stepAbove: T("დასტური ამ თანხის ზემოთ", "Approval above"),
  needsApproval: T("დასტურს მოითხოვს", "will ask for your approval"),
  overBudget: T("ჯამი ნაშთს აჭარბებს: აგენტი ყველაფერს ვერ იყიდის.", "The total is more than what is left: the agent cannot buy everything."),
  overPayment: T("ერთი გადახდის ლიმიტს აჭარბებს", "is over the per-payment limit"),
  editRequest: T("მოთხოვნის რედაქტირება", "Edit request"),
  notNow: T("ტექსტი კალათიდან იწერება; ხელით შეცვლა კალათას გადაწერს.", "The text is written from the cart; a cart change rewrites it."),
  more: (n: number) => ({ ka: `გაზრდა (${n})`, en: `Increase (${n})` }),
  less: (n: number) => ({ ka: `შემცირება (${n})`, en: `Decrease (${n})` }),
  qty: T("რაოდენობა", "Quantity"),
  gatewayDecides: T("გადახდებს მაინც გეიტვეი ამოწმებს; კალათა მხოლოდ მოთხოვნის დაწერის გზაა.", "The Gateway still checks every payment; the cart is only a way to write the request."),
};
