import type { KindExamples } from "workflow";

import { DOMAIN_RULE, FACT, KIND_OF_LINK, RELATIONSHIP, SET_OF_WORDS, THING } from "./identifiers";

// Every example is an entry of one invented library's model of book loans,
// as the examples of the other kinds are items of its lending module. Each
// trap is an entry a writer of the kind it sits under would write by
// mistake: worded like that kind, yet a correct entry of another kind.

const LOAN = "Loan: One book lent to one member, from the day the member borrows it until they return it.";
const DUE_DATE = "Loan's due date, date: The last day the member may keep the book.";
const LOAN_STATE = "Loan state: The states a loan goes through. Its words: on loan, overdue, returned.";
const BORROWS = "borrows: each Loan is related to exactly one Member, and each Member to any number of Loan";
const E_BOOK = "E-book is a kind of Book";
const FIVE_LOANS = "A member holds at most five loans whose state is on loan.";

/** The examples published with each kind of entry's rules, by kind. */
export const MODEL_EXAMPLES: Readonly<Record<string, KindExamples>> = {
  [THING]: {
    good: { text: LOAN },
    traps: [
      { kind: FACT, text: DUE_DATE, why: "This answers which fact a thing holds: a due date is a value each loan has, not something the domain deals with on its own." },
      { kind: SET_OF_WORDS, text: LOAN_STATE, why: "This answers which words a value can be: the states are the values of a loan's fact, not a thing." },
      { kind: RELATIONSHIP, text: BORROWS, why: "This answers how two things are related: it links members to loans, and names no new thing." },
      { kind: KIND_OF_LINK, text: E_BOOK, why: "This answers which thing is a kind of another: it says what an e-book holds, not what one is." },
      { kind: DOMAIN_RULE, text: FIVE_LOANS, why: "This answers what must always hold: it limits a member's loans, it does not say what a loan is." },
    ],
  },
  [FACT]: {
    good: { text: DUE_DATE, details: "Its thing is Loan." },
    traps: [
      { kind: THING, text: "Due date: The day by which something must be returned.", why: "This answers which thing the domain deals with, yet a due date exists only as a value of a loan: write it as a fact of Loan." },
      { kind: SET_OF_WORDS, text: LOAN_STATE, why: "This answers which words a value can be: the loan's state is the fact, and this set is its kind of value." },
      { kind: RELATIONSHIP, text: BORROWS, why: "This answers how two things are related: a loan's member is another thing, related to it, not a value it holds." },
      { kind: KIND_OF_LINK, text: E_BOOK, why: "This answers which thing is a kind of another: an e-book holds a book's facts, it is not a value of a book." },
      { kind: DOMAIN_RULE, text: "A loan's due date is never before the day it is borrowed.", why: "This answers what must always hold among facts: it relates two facts' values, it adds no fact." },
    ],
  },
  [SET_OF_WORDS]: {
    good: { text: LOAN_STATE },
    traps: [
      { kind: THING, text: "Loan state: One stage of a loan's life, such as overdue.", why: "This answers which thing the domain deals with, yet nothing is held of a state: it is one of a few words, a set of words." },
      { kind: FACT, text: "Loan's state, Loan state: Where the loan stands now.", why: "This answers which fact a thing holds: it takes the set of words as its kind of value, it does not list the words." },
      { kind: RELATIONSHIP, text: "is in: each Loan is related to exactly one Loan state, and each Loan state to any number of Loan", why: "This answers how two things are related, yet a state is a word, not a thing: give the loan a fact taking the set of words." },
      { kind: KIND_OF_LINK, text: "Overdue loan is a kind of Loan", why: "This answers which thing is a kind of another: an overdue loan is a loan whose state is overdue, which a set of words says without a new thing." },
      { kind: DOMAIN_RULE, text: "A loan whose due date has passed and that is not returned is overdue.", why: "This answers what must always hold among facts: it says when a state applies, not which states there are." },
    ],
  },
  [RELATIONSHIP]: {
    good: { text: BORROWS },
    traps: [
      { kind: THING, text: "Borrowing: A member's taking of a book home.", why: "This answers which thing the domain deals with: if a borrowing holds facts of its own, it is the thing Loan; else it is a relationship." },
      { kind: FACT, text: "Loan's member, text: The name of the member who borrowed the book.", why: "This answers which fact a thing holds, yet a member is a thing: relate the loan to Member instead of holding a member's name." },
      { kind: SET_OF_WORDS, text: "Borrower type: Who may borrow. Its words: adult, child, staff.", why: "This answers which words a value can be: it sorts members, it relates no two things." },
      { kind: KIND_OF_LINK, text: "Staff member is a kind of Member", why: "This answers which thing is a kind of another: a staff member is a member, not related to one." },
      { kind: DOMAIN_RULE, text: "A member holds no loan of a book they reserved for someone else.", why: "This answers what must always hold among things: it limits which loans exist, it adds no relationship." },
    ],
  },
  [KIND_OF_LINK]: {
    good: { text: E_BOOK, details: "E-book then holds every fact and relationship of Book." },
    traps: [
      { kind: THING, text: "E-book: A book read on a screen, lent as a file.", why: "This answers which thing the domain deals with: it defines E-book, and a kind-of link then makes it a kind of Book." },
      { kind: FACT, text: "Book's format, Book format: Whether the book is printed or electronic.", why: "This answers which fact a thing holds: a format tells books apart where no kind holds anything of its own." },
      { kind: SET_OF_WORDS, text: "Book format: The forms a book is lent in. Its words: printed, electronic.", why: "This answers which words a value can be: the formats are values, not things that are kinds of Book." },
      { kind: RELATIONSHIP, text: "copy of: each Copy is related to exactly one Book, and each Book to at least one Copy", why: "This answers how two things are related: a copy is of a book, it is not a kind of book." },
      { kind: DOMAIN_RULE, text: "An e-book's loan ends on its due date, without a return.", why: "This answers what must always hold: it says how e-book loans end, not what an e-book is a kind of." },
    ],
  },
  [DOMAIN_RULE]: {
    good: { text: FIVE_LOANS, details: "Mentions Member, Loan and Loan's state." },
    traps: [
      { kind: THING, text: "Loan limit: The most loans a member may hold at once.", why: "This answers which thing the domain deals with, yet a limit is no thing of the domain: state what must hold as a domain rule." },
      { kind: FACT, text: "Member's loan limit, whole number: The most loans the member may hold at once.", why: "This answers which fact a thing holds: a limit that differs from member to member is a fact; one limit for all is a domain rule." },
      { kind: SET_OF_WORDS, text: LOAN_STATE, why: "This answers which words a value can be: it lists states, it says nothing that must hold among them." },
      { kind: RELATIONSHIP, text: "holds: each Loan is related to exactly one Member, and each Member to at most five Loan", why: "This answers how two things are related, and a count is one of exactly one, at most one, at least one or any number: a limit of five is a domain rule." },
      { kind: KIND_OF_LINK, text: "Child member is a kind of Member", why: "This answers which thing is a kind of another: it says what a child member holds, not what must always hold." },
    ],
  },
};
